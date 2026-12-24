import './stderr-console';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { formatSim } from '../../src/graph/simulate';
import type { FlowState } from '../../src/graph/types';
import { ROOT } from './io';
import * as ops from './ops';
import { estimateCost, evaluateGraph, getNodeOutput, importMap, listVariants, pin, stopWorker, unpin, type EvalResult, type NodeResult } from './pipeline';

// The content graphs as MCP tools (docs/content-graphs.md, decision 6): the same operations as the editor and
// `npm run graph`, over tools/graph/ops.ts and the pipeline evaluator. Registered in .mcp.json, so Claude Code offers
// it in this repo. stdio transport: stdout is protocol only (stderr-console.ts), and the Python pipeline worker is
// stopped when idle and on exit.

const server = new McpServer({ name: 'berghain-graph', version: '1.0.0' });

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Reply = { content: Content[]; isError?: boolean };

const text = (t: string): Content => ({ type: 'text', text: t });
const json = (v: unknown): Content => text(JSON.stringify(v, null, 2));
const reply = (...content: Content[]): Reply => ({ content });

// Every tool: errors become a readable isError reply instead of a protocol error, and the pipeline worker is stopped
// after a quiet spell so the server holds no Python process between bursts of work.
let idle: NodeJS.Timeout | undefined;
function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, fn: (a: z.infer<z.ZodObject<S>>) => Promise<Reply> | Reply) {
  server.registerTool(name, { description, inputSchema: shape }, (async (a: z.infer<z.ZodObject<S>>) => {
    clearTimeout(idle);
    try {
      return await fn(a);
    } catch (e) {
      return { isError: true, content: [text(e instanceof Error ? e.message : String(e))] };
    } finally {
      idle = setTimeout(() => void stopWorker(), 30_000);
      idle.unref();
    }
  }) as never);
}

// --- shared schema bits --------------------------------------------------------------------------------------------

const graph = z.string().describe('Graph key "<kind>:<id>" (e.g. "dialogue:jule", "pipeline:npc") or a bare id when unique ("jule")');
const nodeId = z.string().describe('Node id within the graph');
const kind = z.enum(['story', 'mission', 'dialogue', 'place', 'pipeline']);
const lang = z.string().optional().describe('Language of the localisation tree, default "en"');
const socketRef = z.string().describe('"node.socket", e.g. "hello.choice:sure" or "ask.in"; just "node" when it has exactly one socket on that side');
const pos = z.tuple([z.number(), z.number()]).optional().describe('Canvas position [x, y]; columns are ~340 apart');
const params = z.record(z.string(), z.unknown()).optional();

// --- thumbnails ------------------------------------------------------------------------------------------------------

// PNG width/height from the IHDR chunk
function pngSize(buf: Buffer): [number, number] {
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

// Sprites are tiny (16px grid); blow small ones up with nearest-neighbour so a model can actually see them
function thumbnail(rel: string): Content | null {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return null;
  let buf = readFileSync(abs);
  const [w, h] = pngSize(buf);
  const f = Math.floor(256 / Math.max(w, h, 1));
  if (f >= 2) {
    const dir = join(ROOT, '.graph-cache/mcp-thumbs');
    mkdirSync(dir, { recursive: true });
    const out = join(dir, `${createHash('sha1').update(buf).digest('hex').slice(0, 16)}x${f}.png`);
    if (!existsSync(out)) {
      const py = `from PIL import Image; import sys; i=Image.open(sys.argv[1]); i.resize((i.width*${f}, i.height*${f}), Image.NEAREST).save(sys.argv[2])`;
      spawnSync(process.env.PYTHON ?? 'python3', ['-c', py, abs, out], { stdio: 'ignore' });
    }
    if (existsSync(out)) buf = readFileSync(out);
  }
  return { type: 'image', data: buf.toString('base64'), mimeType: 'image/png' };
}

const images = (paths: string[], max: number) => paths.slice(0, max).map(thumbnail).filter((c): c is Content => !!c);

const brief = (r: NodeResult) => ({
  id: r.id,
  type: r.type,
  status: r.status,
  ...(r.error && { error: r.error }),
  ...(r.warnings.length && { warnings: r.warnings }),
  ...(r.written.length && { written: r.written }),
  ...(r.provisional.length && { provisional: r.provisional }),
  ...(r.costUsd && { costUsd: r.costUsd }),
});

const evalSummary = (r: EvalResult) => ({ graph: r.graph, ok: r.ok, written: r.written, costUsd: r.costUsd, nodes: Object.values(r.nodes).map(brief) });

// --- graphs ----------------------------------------------------------------------------------------------------------

tool('list_graphs', 'List the content graphs (story, missions, dialogue, asset pipelines) with their keys, titles and sizes.', { kind: kind.optional() }, ({ kind }) =>
  reply(json(ops.listGraphs(kind))),
);

tool(
  'get_graph',
  'Read one graph. "summary" (default) is a compact readable outline: nodes, params, choices/exits with their conditions, effects, where each leads, and the current English text. "json" is the raw file.',
  { graph, format: z.enum(['summary', 'json']).optional(), lang },
  ({ graph, format, lang }) => reply(format === 'json' ? json(ops.getGraph(graph)) : text(ops.showGraph(graph, lang))),
);

tool(
  'create_graph',
  "Create a graph from the editor's starter (dialogue: start → hello line; story/mission: a start node; pipeline: empty).",
  { kind, id: z.string().describe('lowercase letters, digits, _'), title: z.string().optional() },
  ({ kind, id, title }) => reply(json(ops.createGraph(kind, id, title))),
);

tool('delete_graph', 'Delete a graph file. Git keeps the history.', { graph }, ({ graph }) => {
  ops.deleteGraph(graph);
  return reply(text(`deleted ${graph}`));
});

tool('rename_graph', "Rename a graph; its localisation keys (talk.<id>.* / missions.<id>.*) move along.", { graph, id: z.string() }, ({ graph, id }) => {
  const g = ops.renameGraph(graph, id);
  return reply(text(`renamed to ${g.kind}:${g.id}`));
});

tool(
  'set_graph_field',
  'Set a graph-level field: "title", "notes" (tone notes used for drafting) or "meta.<name>" (e.g. meta.broke = the node a dialogue goes to when a price can\'t be paid, meta.autostart). null removes.',
  { graph, path: z.string(), value: z.unknown() },
  ({ graph, path, value }) => reply(text(`✓ ${ops.setGraphField(graph, path, value).path}: ${path}`)),
);

// --- nodes and edges -------------------------------------------------------------------------------------------------

tool(
  'add_node',
  'Add a node. Params start from the type\'s defaults (see node_types) and are merged with `params`. The id defaults to the type name (line, line_2, …); dialogue text keys derive from node ids, so pick readable ones.',
  { graph, type: z.string().describe('Node type, e.g. dialogue.line, machine.step, source.python, out.asset'), id: z.string().optional(), pos, params },
  ({ graph, ...a }) => {
    const r = ops.addNode(graph, a);
    return reply(text(`✓ ${r.path}`), json(r.result));
  },
);

tool(
  'update_node',
  'Change a node: rename it (edges, meta.broke and its dialogue text keys follow), change its type or position, or merge `params` (a null value removes that param). For one field inside a list row use set_param.',
  { graph, node: nodeId, id: z.string().optional().describe('new id'), type: z.string().optional(), pos, params },
  ({ graph, node, ...u }) => {
    const r = ops.updateNode(graph, node, u);
    return reply(text(`✓ ${r.path}`), json(r.result));
  },
);

tool('remove_node', 'Remove a node and every edge touching it.', { graph, node: nodeId }, ({ graph, node }) => {
  const r = ops.removeNode(graph, node);
  return reply(text(`✓ ${r.path}: removed ${node} and ${r.result.edges} edge(s)`));
});

tool(
  'connect',
  'Connect an output socket to an input socket. Flow outputs are "next", "else", "branch:<id>", "choice:<id>", "exit:<id>"; flow inputs are "in". A flow output leads to one place and a single pipeline input takes one edge, so an existing edge there is replaced.',
  { graph, from: socketRef, to: socketRef },
  ({ graph, from, to }) => {
    const r = ops.connect(graph, from, to);
    return reply(text(`✓ ${r.path}: ${from} → ${to}${r.result.replaced ? ` (replaced ${r.result.replaced})` : ''}`));
  },
);

tool('disconnect', 'Remove the edges leaving `from` (only those going to `to`, when given).', { graph, from: socketRef, to: socketRef.optional() }, ({ graph, from, to }) => {
  const r = ops.disconnect(graph, from, to);
  return reply(text(`✓ ${r.path}: removed ${r.result.removed} edge(s)`));
});

tool(
  'set_param',
  'Set one node param by dotted path. List rows by index or by id: "choices[2].when", "choices[sure].do", "exits[pfand].on", "branches[after].when"; a missing [id] row is appended. Scalars: "prompt", "path", "enter". null removes the field (or the whole row for a path ending in [i]/[id]). Conditions/effects use the expression language (node_types lists the functions).',
  { graph, node: nodeId, path: z.string(), value: z.unknown().describe('Any JSON value; null removes') },
  ({ graph, node, path, value }) => {
    const r = ops.setParam(graph, node, path, value);
    return reply(text(`✓ ${r.path}: ${node} ${path}`), json(r.result.params));
  },
);

// --- text and registry -----------------------------------------------------------------------------------------------

tool(
  'get_text',
  'Read localisation: one dotted key, or with `graph` every key that graph uses (talk.<npc>.<node>.line / .<choice>, missions.<id>.<step>) and its current text, missing ones as null.',
  { key: z.string().optional(), graph: graph.optional(), lang },
  ({ key, graph, lang }) => {
    if (graph) return reply(json(Object.fromEntries(Object.entries(ops.textKeys(graph, lang)).map(([k, v]) => [k, v ?? null]))));
    if (!key) throw new Error('give key or graph');
    return reply(json(ops.getText(key, lang) ?? null));
  },
);

tool(
  'set_text',
  'Write one localisation string (public/assets/localisation/data.json). Dialogue: talk.<npc>.<node>.line for what the NPC says (a "|" separates variants for repeat visits), talk.<npc>.<node>.<choice> for the player\'s reply. Missions: missions.<id>.title, missions.<id>.<step>.',
  { key: z.string(), value: z.string(), lang },
  ({ key, value, lang }) => {
    ops.setText(key, value, lang);
    return reply(text(`✓ ${lang ?? 'en'} ${key}`));
  },
);

tool('get_registry', 'Read content/registry.json (items with prices in cents and icons, npcs, events the game emits, constants), or one dotted path.', { path: z.string().optional() }, ({ path }) =>
  reply(json(ops.getRegistry(path) ?? null)),
);

tool(
  'update_registry',
  'Set one registry entry by dotted path, e.g. "items.weed.price" = 1200, "constants.jule_tip" = 500, "events.door.opened" = {"notes": "…"}, "npcs.kiosk" = {"notes": "…"}. null removes.',
  { path: z.string(), value: z.unknown() },
  ({ path, value }) => {
    ops.setRegistry(path, value);
    return reply(text(`✓ content/registry.json: ${path}`));
  },
);

tool(
  'node_types',
  'The vocabulary: every node type with its doc, kinds, input/output sockets and params (types, defaults, list fields), plus the expression language for conditions and effects (functions with argument kinds, variables, operators).',
  { kind: kind.optional(), type: z.string().optional().describe('one type, or a prefix like "op." or "dialogue."') },
  ({ kind, type }) => reply(json({ nodeTypes: ops.nodeTypes({ kind, type }), expressions: ops.expressionDocs() })),
);

// --- checks ----------------------------------------------------------------------------------------------------------

tool('validate', 'Check every graph: structure, sockets, expressions against the registry, cross-graph flags/events, pipeline params and output ownership. `npm run build` fails on errors.', {}, () => {
  const r = ops.validateContent();
  const lines = r.problems.map(ops.fmtProblem);
  lines.push(`${r.graphs} graphs, ${r.errors} error(s), ${r.warnings} warning(s)`);
  return { content: [text(lines.join('\n'))], isError: r.errors > 0 };
});

const flowState = z
  .object({
    inventory: z.array(z.string()).optional(),
    flags: z.array(z.string()).optional(),
    money: z.number().optional().describe('cents'),
    chapter: z.number().optional(),
    time: z.number().optional().describe('minutes since 22:00; the night ends at 480'),
    missions: z.record(z.string(), z.string()).optional(),
  })
  .optional();

tool(
  'simulate',
  'Run a flow scenario non-interactively with the game\'s runtime and return the effect log and final state. Steps: "boot" (new game: starts the story), "talk <npc>: <choice>, <choice>" (fails if a choice isn\'t offered), "emit <event>", "give <item> [n]", "take <item>", "pay <cents>", "charge <cents>", "money <cents>", "time <minutes since 22:00>", "set <flag>", "unset <flag>", "expect <condition>"; places: "enter <place>[: here tags]" (the scene starts, e.g. "enter ubahn: fhain, arriving"), "interact <place> <target>[: here tags]" (the action button, e.g. "interact spati pfand"), "use <place> <inspect node> <spot>" (a close-up hotspot), "says <text>" (the last enter/interact said this, any variant). Use before browser-testing any story, mission, dialogue or place change.',
  { steps: z.array(z.string()), state: flowState.describe('Starting state; default empty, chapter 0'), expect: flowState.describe('Final state to check: money/chapter/time exact, inventory/flags as sets, missions per key') },
  ({ steps, state, expect }) => {
    const r = ops.runScenario({ steps, state: state as Partial<FlowState>, expect: expect as Partial<FlowState> });
    return { content: [text(formatSim(r)), json({ ok: r.ok, failures: r.failures, state: r.state, talk: r.talk, script: r.script })], isError: !r.ok };
  },
);

tool('run_tests', 'Run the regression scenarios in content/tests/*.scenario.json (also part of npm run build).', { filter: z.string().optional() }, ({ filter }) => {
  const res = ops.runTests(filter);
  const lines = res.map((t) => `${t.result.ok ? '✓' : '✗'} ${t.name} (${t.file})${t.result.failures.map((f) => `\n    ${f}`).join('')}`);
  return { content: [text(lines.join('\n') || 'no scenarios')], isError: res.some((t) => !t.result.ok) };
});

// --- pipelines -------------------------------------------------------------------------------------------------------

const pkey = (k: string) => (k.includes(':') ? k : `pipeline:${k}`);

tool(
  'run_pipeline',
  'Evaluate an asset pipeline and write its outputs, from cache where possible. Never calls a model provider (model nodes use their pinned results; see regenerate).',
  {
    graph,
    nodes: z.array(z.string()).optional().describe('only these nodes and what they depend on'),
    aseprite: z.boolean().optional().describe('write the .aseprite copies (default true; needs Aseprite)'),
    force: z.boolean().optional().describe('ignore the cache and rewrite every output'),
  },
  async ({ graph, nodes, aseprite, force }) => reply(json(evalSummary(await evaluateGraph(pkey(graph), { nodes, aseprite, force })))),
);

tool(
  'import_map',
  "Bring in a map exported from the Sprite Fusion tilemap editor (map.zip): copies it to art/maps/<level>.zip, adds a source.sprite_fusion node next to the level's built layout in its pick, picks it and runs that pipeline. Pick 0 again to go back to the built layout.",
  { level: z.string().describe('tile level file stem: street, fhain, ubahn or ubahn_fhain'), zip: z.string().describe('path to the exported .zip') },
  async ({ level, zip }) => {
    const r = importMap(level, zip);
    const res = await evaluateGraph(r.graph);
    return reply(json({ ...r, ...evalSummary(res) }), ...images(res.nodes[r.node]?.thumbnails ?? [], 1));
  },
);

tool('estimate_cost', 'Estimate what regenerating model nodes (default: all in the graph) would cost in USD. Free, needs no keys.', { graph, nodes: z.array(z.string()).optional() }, async ({ graph, nodes }) =>
  reply(json(await estimateCost(pkey(graph), nodes))),
);

tool(
  'regenerate',
  'Call the model provider for these model nodes (costs real money). Without `confirm_cost_usd`, or with less than the estimate, nothing is called and the estimate is returned: show it to the user, then call again with confirm_cost_usd ≥ the estimate. Results are unpinned variants; look at them with list_variants and pin one.',
  {
    graph,
    nodes: z.array(z.string()).min(1),
    confirm_cost_usd: z.number().optional().describe('the most you agree to spend; must be ≥ the estimate'),
    aseprite: z.boolean().optional(),
  },
  async ({ graph, nodes, confirm_cost_usd, aseprite }) => {
    const k = pkey(graph);
    const est = await estimateCost(k, nodes);
    if (confirm_cost_usd === undefined || confirm_cost_usd < est.totalUsd) {
      return {
        isError: true,
        content: [
          text(
            `Not called. Estimated cost: $${est.totalUsd.toFixed(3)}${est.complete ? '' : ' (incomplete: some nodes could not be estimated)'}. ` +
              `Call again with confirm_cost_usd >= ${est.totalUsd.toFixed(3)} once the user agrees.`,
          ),
          json(est),
        ],
      };
    }
    const r = await evaluateGraph(k, { nodes, regenerate: nodes, aseprite });
    const thumbs = nodes.flatMap((n) => r.nodes[n]?.thumbnails ?? []);
    return reply(json({ estimate: est.totalUsd, ...evalSummary(r) }), ...images(thumbs, 8));
  },
);

tool(
  'list_variants',
  "A model node's generated runs for its current inputs and which variant is pinned. Images of the latest run come back as image content so you can compare them.",
  { graph, node: nodeId, images: z.boolean().optional().describe('include the latest run as images (default true)') },
  async ({ graph, node, images: withImages }) => {
    const v = await listVariants(pkey(graph), node);
    const last = v.runs[v.runs.length - 1];
    const pics = withImages === false || !last ? [] : images(last.variants.map((x) => x.image).filter((x): x is string => !!x), 8);
    return reply(json(v), ...pics);
  },
);

tool('pin', 'Pin variant `variant` of a model node (from the latest run, or `run`) to art/generated/ so builds use it.', { graph, node: nodeId, variant: z.number().int(), run: z.string().optional() }, async ({ graph, node, variant, run }) =>
  reply(json(await pin(pkey(graph), node, variant, run))),
);

tool('unpin', "Remove a model node's pin.", { graph, node: nodeId }, async ({ graph, node }) => {
  await unpin(pkey(graph), node);
  return reply(text(`unpinned ${node}`));
});

tool(
  'get_node_output',
  "Evaluate one pipeline node (and only what it depends on, never calling a provider) and return its status, outputs and its thumbnails as images, so you can see what it draws.",
  { graph, node: nodeId, max_images: z.number().int().optional().describe('default 4') },
  async ({ graph, node, max_images }) => {
    const r = await getNodeOutput(pkey(graph), node);
    return reply(json({ ...brief(r), outputs: r.outputs, thumbnails: r.thumbnails }), ...images(r.thumbnails, max_images ?? 4));
  },
);

// --- drafting --------------------------------------------------------------------------------------------------------

tool(
  'draft_text',
  "Draft a dialogue line and its choice replies, or a place's say node (a speech bubble), with the configured text provider (small cost), from the graph's tone notes, the NPC or place, the surrounding lines and what each choice or effect does. Returns the draft; `accept: true` also writes it to localisation. `prompt_only: true` returns the prompt without calling anything.",
  {
    graph,
    node: nodeId,
    lang,
    instruction: z.string().optional().describe('extra direction, e.g. "shorter", "more tired"'),
    provider: z.string().optional(),
    model: z.string().optional(),
    accept: z.boolean().optional(),
    prompt_only: z.boolean().optional(),
  },
  async ({ graph, node, accept, prompt_only, ...opts }) => {
    if (prompt_only) {
      const p = ops.draftPrompt(graph, node, opts);
      return reply(text(`--- system\n${p.system}\n--- prompt\n${p.prompt}`));
    }
    const r = await ops.draftText(graph, node, opts);
    if (accept) ops.acceptDraft(r.keys, opts.lang);
    return reply(json({ provider: r.provider, model: r.model, written: !!accept, keys: r.keys }));
  },
);

// --- lifecycle -------------------------------------------------------------------------------------------------------

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearTimeout(idle);
  await stopWorker().catch(() => {});
  process.exit(0);
}
process.stdin.on('end', () => void shutdown());
process.stdin.on('close', () => void shutdown());
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

const transport = new StdioServerTransport();
transport.onclose = () => void shutdown();
await server.connect(transport);
console.error('berghain-graph MCP server ready on stdio');
