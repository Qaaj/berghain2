import { graphKey, loadGraphs, readLocalisation, readRegistry } from './io';
import {
  estimateCost,
  evaluateGraph,
  listVariants,
  pin,
  pipelineValidator,
  stopWorker,
  type NodeResult,
} from './pipeline';
import { validate } from '../../src/graph/validate';

// npm run graph -- <command>. Minimal on purpose; the next tools build on the same API (tools/graph/pipeline).

const USAGE = `usage: npm run graph -- <command>

  run [key...]            evaluate pipelines (default: all) and write their assets
      --nodes a,b         only these nodes and what they depend on (needs one key)
      --regenerate a,b    call the provider for these model nodes (costs money; see cost)
      --no-aseprite       skip the .aseprite copies
      --force             ignore the cache, rewrite every output
      --quiet             only print problems and the summary
  validate                check every content graph
  cost <key> [node...]    estimate what regenerating would cost
  variants <key> <node>   list a model node's generated variants and its pin
  pin <key> <node> <i> [run]   pin variant i (of the latest run, or of run)

keys look like pipeline:npc (the pipeline: prefix is optional).`;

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
  if (v && !v.startsWith('--')) {
    args.splice(i, 2);
    return v;
  }
  args.splice(i, 1);
  return true;
}

const list = (v: string | true | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const key = (k: string) => (k.includes(':') ? k : `pipeline:${k}`);

async function run(args: string[]) {
  const nodes = list(flag(args, '--nodes'));
  const regenerate = list(flag(args, '--regenerate'));
  const aseprite = flag(args, '--no-aseprite') ? false : undefined;
  const force = !!flag(args, '--force');
  const quiet = !!flag(args, '--quiet');
  const keys = args.length ? args.map(key) : loadGraphs().filter((g) => g.kind === 'pipeline').map(graphKey);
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

function validateAll() {
  const graphs = loadGraphs();
  const { problems } = validate({
    graphs,
    registry: readRegistry(),
    localisation: readLocalisation().en as Record<string, unknown> | undefined,
    extra: pipelineValidator(graphs),
  });
  for (const p of problems) {
    console.log(`${p.severity === 'error' ? '✗' : '!'} ${p.graph}${p.node ? `/${p.node}` : ''}${p.field ? ` ${p.field}` : ''}: ${p.message}`);
  }
  const errors = problems.filter((p) => p.severity === 'error').length;
  console.log(`${graphs.length} graphs, ${errors} error(s), ${problems.length - errors} warning(s)`);
  if (errors) process.exitCode = 1;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'run':
      return run(args);
    case 'validate':
      return validateAll();
    case 'cost': {
      const [k, ...nodes] = args;
      if (!k) throw new Error(USAGE);
      return console.log(JSON.stringify(await estimateCost(key(k), nodes.length ? nodes : undefined), null, 2));
    }
    case 'variants': {
      const [k, node] = args;
      if (!k || !node) throw new Error(USAGE);
      return console.log(JSON.stringify(await listVariants(key(k), node), null, 2));
    }
    case 'pin': {
      const [k, node, i, runId] = args;
      if (!k || !node || i === undefined) throw new Error(USAGE);
      const r = await pin(key(k), node, Number(i), runId);
      return console.log(`pinned ${r.file} (${r.sidecar})`);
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
