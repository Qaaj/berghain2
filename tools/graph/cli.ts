import { existsSync } from 'node:fs';
import { graphKey, loadGraphs } from './io';
import * as ops from './ops';
import {
  estimateCost,
  evaluateGraph,
  getNodeOutput,
  hasLevels,
  importMap,
  listVariants,
  pin,
  stopWorker,
  unpin,
  type NodeResult,
} from './pipeline';
import { formatSim, type Scenario } from '../../src/graph/simulate';
import type { GraphKind } from '../../src/graph/types';

// npm run graph -- <command>: every content-graph operation, scriptable. The MCP server (tools/graph/mcp.ts) offers the
// same operations; both are thin layers over tools/graph/ops.ts and tools/graph/pipeline.

const USAGE = `usage: npm run graph -- <command>

graphs (<graph> is kind:id, or a bare id when it's unique)
  list [kind] [--json]                    every graph, optionally one kind
  show <graph> [--json] [--lang en]       compact summary (or the raw JSON)
  create <kind> <id> [--title T]          new graph from the editor's starter
  delete <graph>
  rename <graph> <new-id>                 moves its text keys along
  set-graph <graph> <title|notes|meta.x> <value>

nodes and edges
  node add <graph> <type> [--id x] [--pos x,y] [--params JSON]
  node update <graph> <node> [--id new] [--type t] [--pos x,y] [--params JSON]   (params merge; null removes)
  node remove <graph> <node>              and its edges
  connect <graph> <from> <to>             node.socket, e.g. hello.choice:sure ask (one-socket nodes need no socket)
  disconnect <graph> <from> [to]
  set <graph> <node> <path> <value>       a param by path: prompt, choices[2].when, choices[sure].do, exits[pfand].on
                                          value is JSON if it parses, else a string (--string forces); null removes
  get <graph> <node> [path]

text, registry, vocabulary
  text get <key> [--lang en]
  text set <key> <value> [--lang en]      localisation (public/assets/localisation/data.json)
  text keys <graph> [--lang en]           the keys a graph uses and their text (missing ones flagged)
  draft <graph> <node> [--lang en] [--instruction "..."] [--provider id] [--model m] [--accept] [--prompt]
                                          draft a dialogue line or a place's say node with the text provider; --accept writes it
  registry [path]                         content/registry.json, or one path (items.weed.price)
  registry set <path> <value>
  node-types [kind|type] [--json]         node types: docs, sockets, params
  functions [--json]                      the expression language (conditions and effects)

checks
  validate [--json]                       exit 1 on errors
  simulate [file.json] [--state JSON] [--json] [step...]
                                          run a flow scenario, e.g. simulate boot 'talk jule: sure, deal, take' 'give weed'
                                          places: 'enter ubahn: fhain, arriving', 'interact spati pfand', 'use neukoelln container bottle', 'says +0.25'
  test [filter] [--json]                  run content/tests/*.scenario.json

pipelines
  run [graph...]          evaluate pipelines (default: all) and write their assets
      --levels            only the pipelines that build levels (npm run maps)
      --nodes a,b         only these nodes and what they depend on (needs one graph)
      --regenerate a,b    call the provider for these model nodes (costs money; see cost)
      --no-aseprite       skip the .aseprite copies
      --force             ignore the cache, rewrite every output
      --quiet             only print problems and the summary
  output <graph> <node> [--json]   one node's status, outputs and thumbnails (never calls a provider)
  cost <graph> [node...]  estimate what regenerating would cost
  variants <graph> <node> list a model node's generated variants and its pin
  pin <graph> <node> <i> [run]     pin variant i (of the latest run, or of run)
  unpin <graph> <node>
  import-map <level> <map.zip>     copy a Sprite Fusion export to art/maps/<level>.zip, add it to the level's
                                   pick, pick it and run that pipeline (npm run import-map)

pipeline keys may drop the pipeline: prefix.`;

const ICON: Record<NodeResult['status'], string> = {
  cached: '·',
  ran: '✓',
  pinned: '📌',
  unpinned: '?',
  missing: '…',
  error: '✗',
  skipped: '-',
};

function flag(args: string[], name: string): string | true | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v !== undefined && !v.startsWith('--')) {
    args.splice(i, 2);
    return v;
  }
  args.splice(i, 1);
  return true;
}

// Boolean flags must not swallow the next argument
function bool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

const str = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined);
const list = (v: string | true | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const pkey = (k: string) => (k.includes(':') ? k : `pipeline:${k}`);
const json = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const need = (...vals: (string | undefined)[]) => {
  if (vals.some((v) => v === undefined)) throw new Error(USAGE);
};

function parseValue(s: string, asString: boolean): unknown {
  if (asString) return s;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function pos(v: string | true | undefined): [number, number] | undefined {
  if (typeof v !== 'string') return undefined;
  const [x, y] = v.split(',').map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`--pos wants x,y`);
  return [x, y];
}

const params = (v: string | true | undefined) => (typeof v === 'string' ? (JSON.parse(v) as Record<string, unknown>) : undefined);
const wrote = (path: string, what = '') => console.log(`✓ ${path}${what ? `: ${what}` : ''}`);

async function run(args: string[]) {
  const nodes = list(flag(args, '--nodes'));
  const regenerate = list(flag(args, '--regenerate'));
  const aseprite = bool(args, '--no-aseprite') ? false : undefined;
  const force = bool(args, '--force');
  const quiet = bool(args, '--quiet');
  const levels = bool(args, '--levels');
  const keys = args.length ? args.map(pkey) : loadGraphs().filter((g) => g.kind === 'pipeline' && (!levels || hasLevels(g))).map(graphKey);
  if (nodes && keys.length !== 1) throw new Error('--nodes needs exactly one graph key');
  if (aseprite === false) console.warn('warning: --no-aseprite, the .aseprite copies are not updated');
  if (regenerate?.length) {
    const est = await estimateCost(keys[0], regenerate);
    console.log(`regenerating ${regenerate.join(', ')}: about $${est.totalUsd.toFixed(3)}${est.complete ? '' : ' (incomplete estimate)'}`);
  }
  let ok = true;
  let written = 0;
  for (const k of keys) {
    const t0 = Date.now();
    const res = await evaluateGraph(k, {
      nodes,
      regenerate,
      aseprite,
      force,
      onNode: (r) => {
        const bad = r.status === 'error' || r.status === 'skipped' || r.status === 'missing';
        if (quiet && !bad && !r.warnings.length) return;
        const what = r.written.length ? ` → ${r.written.join(', ')}` : r.error ? `: ${r.error}` : '';
        console.log(`  ${ICON[r.status]} ${r.id.padEnd(28)} ${r.status}${what}`);
        for (const w of r.warnings) console.log(`      warning: ${w}`);
      },
    });
    ok &&= res.ok;
    written += res.written.length;
    const counts = Object.values(res.nodes).reduce<Record<string, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
    console.log(
      `${res.ok ? '✓' : '✗'} ${res.graph}: ${Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(', ')}` +
        `${res.costUsd ? `, $${res.costUsd.toFixed(3)} spent` : ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
    );
  }
  console.log(`${written} file(s) changed`);
  if (!ok) process.exitCode = 1;
}

function validate(args: string[]) {
  const r = ops.validateContent();
  if (bool(args, '--json')) json(r);
  else {
    for (const p of r.problems) console.log(ops.fmtProblem(p));
    console.log(`${r.graphs} graphs, ${r.errors} error(s), ${r.warnings} warning(s)`);
  }
  if (r.errors) process.exitCode = 1;
}

function simulateCmd(args: string[]) {
  const asJson = bool(args, '--json');
  const state = str(flag(args, '--state'));
  let scenario: Scenario = { steps: [] };
  if (args[0]?.endsWith('.json') && existsSync(args[0])) scenario = ops.readScenario(args.shift()!);
  if (state) scenario.state = { ...scenario.state, ...JSON.parse(state) };
  scenario.steps = [...scenario.steps, ...args];
  if (!scenario.steps.length) throw new Error('simulate needs steps (or a scenario file), e.g. simulate boot "talk jule: sure, deal, take"');
  const r = ops.runScenario(scenario);
  if (asJson) json(r);
  else console.log(formatSim(r));
  if (!r.ok) process.exitCode = 1;
}

function test(args: string[]) {
  const asJson = bool(args, '--json');
  const t0 = Date.now();
  const results = ops.runTests(args[0]);
  if (asJson) json(results.map((t) => ({ file: t.file, name: t.name, ok: t.result.ok, failures: t.result.failures })));
  else {
    for (const t of results) {
      console.log(`${t.result.ok ? '✓' : '✗'} ${t.name}  (${t.file})`);
      for (const f of t.result.failures) console.log(`    ${f}`);
    }
    const bad = results.filter((t) => !t.result.ok).length;
    console.log(`${results.length} scenario(s), ${bad} failed (${Date.now() - t0}ms)`);
  }
  if (!results.length) console.log('no scenarios in content/tests/');
  if (results.some((t) => !t.result.ok)) process.exitCode = 1;
}

function nodeCmd(args: string[]) {
  const [sub, g, a] = args.splice(0, 3);
  need(sub, g, a);
  if (sub === 'add') {
    const r = ops.addNode(g, { type: a, id: str(flag(args, '--id')), pos: pos(flag(args, '--pos')), params: params(flag(args, '--params')) });
    wrote(r.path, `added ${r.result.id}`);
    return json(r.result);
  }
  if (sub === 'update') {
    const r = ops.updateNode(g, a, { id: str(flag(args, '--id')), type: str(flag(args, '--type')), pos: pos(flag(args, '--pos')), params: params(flag(args, '--params')) });
    wrote(r.path, `updated ${r.result.id}`);
    return json(r.result);
  }
  if (sub === 'remove') {
    const r = ops.removeNode(g, a);
    return wrote(r.path, `removed ${a} and ${r.result.edges} edge(s)`);
  }
  throw new Error(USAGE);
}

function textCmd(args: string[]) {
  const lang = str(flag(args, '--lang')) ?? 'en';
  const [sub, k, value] = args;
  need(sub, k);
  if (sub === 'get') return json(ops.getText(k, lang) ?? null);
  if (sub === 'set') {
    need(value);
    ops.setText(k, value, lang);
    return wrote('public/assets/localisation/data.json', `${lang} ${k}`);
  }
  if (sub === 'keys') {
    for (const [key, v] of Object.entries(ops.textKeys(k, lang))) console.log(`${v === undefined ? '✗' : ' '} ${key}${v === undefined ? '  (missing)' : `  ${JSON.stringify(v)}`}`);
    return;
  }
  throw new Error(USAGE);
}

async function draftCmd(args: string[]) {
  const opts = { lang: str(flag(args, '--lang')), instruction: str(flag(args, '--instruction')), provider: str(flag(args, '--provider')), model: str(flag(args, '--model')) };
  const accept = bool(args, '--accept');
  const promptOnly = bool(args, '--prompt');
  const [g, node] = args;
  need(g, node);
  if (promptOnly) {
    const p = ops.draftPrompt(g, node, opts);
    return console.log(`--- system\n${p.system}\n--- prompt\n${p.prompt}`);
  }
  const r = await ops.draftText(g, node, opts);
  console.log(`draft by ${r.provider} (${r.model}):`);
  for (const [k, v] of Object.entries(r.keys)) console.log(`  ${k}: ${JSON.stringify(v)}`);
  if (accept) {
    ops.acceptDraft(r.keys, opts.lang);
    wrote('public/assets/localisation/data.json', `${Object.keys(r.keys).length} key(s)`);
  } else console.log('(not written; --accept to write it)');
}

function nodeTypesCmd(args: string[]) {
  const asJson = bool(args, '--json');
  const [f] = args;
  const kinds = ['story', 'mission', 'dialogue', 'place', 'pipeline'];
  const types = ops.nodeTypes(f ? (kinds.includes(f) ? { kind: f as GraphKind } : { type: f }) : undefined);
  if (asJson) return json(types);
  for (const t of types) {
    console.log(`${t.type}  (${t.kinds.join(', ')})  ${t.doc}`);
    const s = (xs: { name: string; type: string; optional?: boolean; multi?: boolean }[]) =>
      xs.map((x) => `${x.name}:${x.type}${x.optional ? '?' : ''}${x.multi ? '*' : ''}`).join(', ');
    if (t.inputs.length) console.log(`    in: ${s(t.inputs)}`);
    if (t.outputs.length || t.dynamicOutputs) console.log(`    out: ${[s(t.outputs), t.dynamicOutputs].filter(Boolean).join('; ')}`);
    for (const p of t.params) {
      const extra = p.options ? ` ${p.options.join('|')}` : p.fields ? ` [${p.fields.map((x) => `${x.name}:${x.type}`).join(', ')}]` : '';
      console.log(`    ${p.name}: ${p.type}${extra}${p.default !== undefined && p.default !== '' ? ` = ${JSON.stringify(p.default)}` : ''}${p.doc ? `  ${p.doc}` : ''}`);
    }
  }
}

function functionsCmd(args: string[]) {
  const d = ops.expressionDocs();
  if (bool(args, '--json')) return json(d);
  for (const [name, f] of Object.entries(d.functions)) {
    const sig = f.args.map((a, i) => (f.optional && i >= f.args.length - f.optional ? `${a}?` : a)).join(', ');
    console.log(`${`${name}(${sig})`.padEnd(22)} ${f.returns.padEnd(7)} ${f.doc}`);
  }
  for (const [name, v] of Object.entries(d.variables)) console.log(`${name.padEnd(22)} ${v.ret.padEnd(7)} ${v.doc}`);
  console.log(`operators: ${d.operators}\nmessage sizes: ${d.messageSizes.join(', ')}`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args.shift();
  switch (cmd) {
    case 'list': {
      const j = bool(args, '--json');
      const rows = ops.listGraphs(args[0] as GraphKind | undefined);
      if (j) return json(rows);
      for (const r of rows) console.log(`${r.key.padEnd(24)} ${String(r.nodes).padStart(3)} nodes  ${r.title}`);
      return;
    }
    case 'show': {
      const j = bool(args, '--json');
      const lang = str(flag(args, '--lang'));
      need(args[0]);
      return j ? json(ops.getGraph(args[0])) : console.log(ops.showGraph(args[0], lang));
    }
    case 'create': {
      const title = str(flag(args, '--title'));
      const [kind, id] = args;
      need(kind, id);
      const g = ops.createGraph(kind as GraphKind, id, title);
      return console.log(`✓ created ${g.kind}:${g.id}`);
    }
    case 'delete':
      need(args[0]);
      ops.deleteGraph(args[0]);
      return console.log(`✓ deleted ${args[0]}`);
    case 'rename': {
      need(args[0], args[1]);
      const g = ops.renameGraph(args[0], args[1]);
      return console.log(`✓ renamed to ${g.kind}:${g.id}`);
    }
    case 'set-graph': {
      const s = bool(args, '--string');
      need(args[0], args[1], args[2]);
      return wrote(ops.setGraphField(args[0], args[1], parseValue(args[2], s)).path, args[1]);
    }
    case 'node':
      return nodeCmd(args);
    case 'connect': {
      need(args[0], args[1], args[2]);
      const r = ops.connect(args[0], args[1], args[2]);
      return wrote(r.path, `${args[1]} → ${args[2]}${r.result.replaced ? ` (replaced ${r.result.replaced} edge)` : ''}`);
    }
    case 'disconnect': {
      need(args[0], args[1]);
      const r = ops.disconnect(args[0], args[1], args[2]);
      return wrote(r.path, `removed ${r.result.removed} edge(s)`);
    }
    case 'set': {
      const s = bool(args, '--string');
      const [g, node, path, value] = args;
      need(g, node, path, value);
      return wrote(ops.setParam(g, node, path, parseValue(value, s)).path, `${node} ${path}`);
    }
    case 'get':
      need(args[0], args[1]);
      return json(ops.getParam(args[0], args[1], args[2]) ?? null);
    case 'text':
      return textCmd(args);
    case 'draft':
      return draftCmd(args);
    case 'registry': {
      if (args[0] === 'set') {
        const s = bool(args, '--string');
        need(args[1], args[2]);
        ops.setRegistry(args[1], parseValue(args[2], s));
        return wrote('content/registry.json', args[1]);
      }
      return json(ops.getRegistry(args[0]) ?? null);
    }
    case 'node-types':
      return nodeTypesCmd(args);
    case 'functions':
      return functionsCmd(args);
    case 'validate':
      return validate(args);
    case 'simulate':
      return simulateCmd(args);
    case 'test':
      return test(args);
    case 'run':
      return run(args);
    case 'output': {
      const j = bool(args, '--json');
      need(args[0], args[1]);
      const r = await getNodeOutput(pkey(args[0]), args[1]);
      if (j) return json(r);
      console.log(`${ICON[r.status]} ${r.id} (${r.type}) ${r.status}${r.error ? `: ${r.error}` : ''}`);
      for (const [s, o] of Object.entries(r.outputs)) {
        const v = o.type === 'image' && o.images ? ` ${o.images.join(', ')}` : o.text !== undefined ? ` ${JSON.stringify(o.text)}${o.images ? ` (${o.images.join(', ')})` : ''}` : o.value !== undefined ? ` ${o.value}` : '';
        console.log(`  ${s}: ${o.type}${v}`);
      }
      for (const w of r.warnings) console.log(`  warning: ${w}`);
      if (r.status === 'error' || r.status === 'skipped') process.exitCode = 1;
      return;
    }
    case 'import-map': {
      need(args[0], args[1]);
      const r = importMap(args[0], args[1]);
      wrote(r.zip);
      wrote(`content/pipelines/${r.graph.slice('pipeline:'.length)}.graph.json`, `${r.added.length ? `added ${r.added.join(', ')}; ` : ''}${r.pick} picks ${r.node} (${r.picked})`);
      return run([r.graph]);
    }
    case 'cost': {
      const [k, ...nodes] = args;
      need(k);
      return json(await estimateCost(pkey(k), nodes.length ? nodes : undefined));
    }
    case 'variants': {
      const [k, node] = args;
      need(k, node);
      return json(await listVariants(pkey(k), node));
    }
    case 'pin': {
      const [k, node, i, runId] = args;
      need(k, node, i);
      const r = await pin(pkey(k), node, Number(i), runId);
      return console.log(`pinned ${r.file} (${r.sidecar})`);
    }
    case 'unpin': {
      const [k, node] = args;
      need(k, node);
      await unpin(pkey(k), node);
      return console.log(`unpinned ${node}`);
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== 'help') process.exitCode = 1;
  }
}

main()
  .catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => stopWorker());
