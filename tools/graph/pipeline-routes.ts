import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OUTPUT_NODES, PROVIDER_NODES } from '../../src/graph/pipeline-nodes';
import type { Graph } from '../../src/graph/types';
import { ROOT, graphKey, readGraph } from './io';
import {
  estimateCost,
  evaluate,
  getNodeOutput,
  listVariants,
  pin,
  stopWorker,
  unpin,
  type CostEstimate,
  type EvalResult,
  type NodeResult,
} from './pipeline/index';
import { listProviders, registerProvider } from './providers/index';

// The editor's side of the asset pipeline (docs/content-graphs.md, decisions 5, 7 and 8): dev-only routes under
// /__graph/pipeline/ over tools/graph/pipeline/. Runs stream one server-sent event per finished node so the canvas
// updates live; provider calls only happen through /regenerate, and only with a cost the user confirmed.

// Where pipeline images live: the cache, pins, and the output roots (tile kits are written to art/tilesets)
const PIPELINE_ROOTS = ['.graph-cache', 'art/generated', 'public/assets', 'art/tilesets'];

// --- one evaluator at a time per graph -----------------------------------------------------------------------------

const chains = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tail = next.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => chains.get(key) === tail && chains.delete(key));
  return next;
}

// --- lifecycle -----------------------------------------------------------------------------------------------------

// Extra provider adapters from a local module, e.g. a test double: GRAPH_EXTRA_PROVIDERS=/abs/fake.mjs, whose default
// export gets { registerProvider }. Nothing in the repo sets it.
export async function loadExtraProviders(log: (msg: string) => void) {
  const list = (process.env.GRAPH_EXTRA_PROVIDERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const file of list) {
    const m = (await import(pathToFileURL(resolve(file)).href)) as { default?: (api: { registerProvider: typeof registerProvider }) => void };
    m.default?.({ registerProvider });
    log(`graph: loaded extra providers from ${file}`);
  }
}

export function shutdownPipelines() {
  return stopWorker();
}

// --- helpers -------------------------------------------------------------------------------------------------------

async function body<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

const pipelineKey = (key: string) => (key.includes(':') ? key : `pipeline:${key}`);

function downstream(g: Graph, from: string[]): Set<string> {
  const out = new Set(from);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of g.edges) if (out.has(e.from[0]) && !out.has(e.to[0])) (out.add(e.to[0]), (grew = true));
  }
  return out;
}

export interface RunSummary {
  ok: boolean;
  ran: number;
  cached: number;
  pinned: number;
  missing: number;
  errors: number;
  skipped: number;
  written: string[];
  costUsd: number;
  ms: number;
}

function summarise(r: EvalResult, targets: Set<string>, t0: number): RunSummary {
  const s: RunSummary = { ok: r.ok, ran: 0, cached: 0, pinned: 0, missing: 0, errors: 0, skipped: 0, written: r.written, costUsd: r.costUsd, ms: Date.now() - t0 };
  for (const n of Object.values(r.nodes)) {
    if (!targets.has(n.id)) continue;
    if (n.status === 'ran') s.ran++;
    else if (n.status === 'cached') s.cached++;
    else if (n.status === 'pinned' || n.status === 'unpinned') s.pinned++;
    else if (n.status === 'missing') s.missing++;
    else if (n.status === 'error') s.errors++;
    else if (n.status === 'skipped') s.skipped++;
  }
  return s;
}

// Streams an evaluation as server-sent events: `start` {targets}, one `node` per finished node, then `done` {summary}
// or `fail` {error}. A client that went away while queued behind another run is skipped.
async function stream(req: IncomingMessage, res: ServerResponse, key: string, graph: () => Graph, targets: (g: Graph) => string[], regenerate: string[] = [], force = false) {
  let gone = false;
  req.on('close', () => (gone = true));
  res.on('close', () => (gone = true));
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const emit = (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  emit('queued', {});
  try {
    await exclusive(key, async () => {
      if (gone && !regenerate.length) return; // superseded preview; a paid run always finishes
      const g = graph();
      const ids = targets(g);
      const set = new Set(ids);
      const t0 = Date.now();
      emit('start', { targets: ids });
      const r = await evaluate(g, { nodes: ids, regenerate, force, onNode: (n: NodeResult) => emit('node', n) });
      emit('done', { summary: summarise(r, set, t0) });
    });
  } catch (e) {
    emit('fail', { error: e instanceof Error ? e.message : String(e) });
  }
  res.end();
}

// Providers a regenerate of these nodes would use, or the reason it can't (no key, nothing registered)
function providerProblems(g: Graph, ids: string[]): { error: string; hint: string } | null {
  const missing: string[] = [];
  const envs = new Set<string>();
  for (const id of ids) {
    const n = g.nodes.find((x) => x.id === id);
    if (!n) return { error: `no node '${id}' in ${graphKey(g)}`, hint: '' };
    const meta = PROVIDER_NODES[n.type];
    if (!meta) return { error: `'${id}' (${n.type}) doesn't call a model`, hint: '' };
    const want = typeof n.params.provider === 'string' ? n.params.provider : '';
    const all = listProviders(meta.capability);
    const p = want ? all.find((x) => x.id === want) : all.find((x) => x.available());
    if (p?.available()) continue;
    missing.push(`${id} (${meta.capability}${want ? ` via ${want}` : ''})`);
    for (const x of want ? all.filter((x) => x.id === want) : all) x.envKeys.forEach((k) => envs.add(k));
  }
  if (!missing.length) return null;
  const keys = [...envs];
  return {
    error: `No provider key configured for ${missing.join(', ')}.`,
    hint: keys.length
      ? `Add ${keys.join(' or ')} to .env.local at the repo root, then restart npm run dev.`
      : 'No provider for that capability is registered (tools/graph/providers/index.ts).',
  };
}

// Run records hold the seed, which VariantList leaves out; the sidecar tooltip wants it
function withSeeds(list: Awaited<ReturnType<typeof listVariants>>) {
  return {
    ...list,
    runs: list.runs.map((r) => {
      const first = r.variants.find((v) => v.image)?.image;
      let seed: number | undefined;
      if (first) {
        try {
          seed = (JSON.parse(readFileSync(join(ROOT, dirname(first), 'run.json'), 'utf8')) as { seed?: number }).seed;
        } catch {
          // run.json gone: no seed to show
        }
      }
      return { ...r, seed };
    }),
  };
}

// A repo-relative PNG under one of the pipeline roots, or null. Resolves symlinks so a link can't point outside.
export function safePng(path: string): string | null {
  if (!path || path.includes('\0') || isAbsolute(path) || !path.toLowerCase().endsWith('.png')) return null;
  const abs = resolve(ROOT, path);
  const r = relative(ROOT, abs);
  if (r.startsWith('..') || isAbsolute(r)) return null;
  const root = PIPELINE_ROOTS.find((x) => r === x || r.startsWith(x + sep));
  if (!root || !existsSync(abs)) return null;
  let real: string;
  let realRoot: string;
  try {
    real = realpathSync(abs);
    realRoot = realpathSync(join(ROOT, root));
  } catch {
    return null;
  }
  if (!real.startsWith(realRoot + sep) || !statSync(real).isFile()) return null;
  return real;
}

function serveFile(req: IncomingMessage, res: ServerResponse, path: string) {
  const real = safePng(path);
  if (!real) return send(res, 404, { error: `no PNG at '${path}' under ${PIPELINE_ROOTS.join(', ')}` });
  const st = statSync(real);
  const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
  res.setHeader('ETag', etag);
  // Node-cache entries are content-addressed and never change; everything else revalidates
  res.setHeader('Cache-Control', path.startsWith('.graph-cache/nodes/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/png');
  res.end(readFileSync(real));
}

// --- routes --------------------------------------------------------------------------------------------------------

interface RunRequest {
  key: string;
  graph?: Graph; // the editor's working copy (unsaved edits count); default: the file
  nodes?: string[]; // only these (and what they need); default: every node
  downstreamOf?: string[]; // these nodes and everything downstream of them
  outputs?: boolean; // false: leave out.asset / out.data out, so nothing under public/assets is written (previews)
  force?: boolean;
}

interface RegenerateRequest {
  key: string;
  nodes: string[];
  confirmUsd?: number; // the total the user agreed to
  confirmUnknown?: boolean; // agreed although some provider couldn't estimate
}

// Returns true when it handled the route
export async function pipelineRoute(req: IncomingMessage, res: ServerResponse, route: string, url: URL): Promise<boolean> {
  const q = (k: string) => url.searchParams.get(k) ?? '';
  switch (route) {
    case 'POST /pipeline/run': {
      const r = await body<RunRequest>(req);
      const key = pipelineKey(r.key ?? '');
      if (r.graph && (r.graph.kind !== 'pipeline' || graphKey(r.graph) !== key)) return (send(res, 400, { error: `body graph is ${graphKey(r.graph)}, key says ${key}` }), true);
      const graph = () => r.graph ?? readGraph(key);
      const targets = (g: Graph) => {
        let ids = g.nodes.map((n) => n.id);
        if (r.downstreamOf) ids = [...downstream(g, r.downstreamOf.filter((id) => g.nodes.some((n) => n.id === id)))];
        else if (r.nodes) ids = r.nodes.filter((id) => g.nodes.some((n) => n.id === id));
        if (r.outputs === false) ids = ids.filter((id) => !OUTPUT_NODES.includes(g.nodes.find((n) => n.id === id)!.type));
        return ids;
      };
      await stream(req, res, key, graph, targets, [], !!r.force);
      return true;
    }
    case 'GET /pipeline/output': {
      const key = pipelineKey(q('key'));
      send(res, 200, await exclusive(key, () => getNodeOutput(key, q('node'))));
      return true;
    }
    case 'GET /pipeline/variants': {
      const key = pipelineKey(q('key'));
      try {
        send(res, 200, withSeeds(await exclusive(key, () => listVariants(key, q('node')))));
      } catch (e) {
        send(res, 400, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    case 'GET /pipeline/estimate': {
      const key = pipelineKey(q('key'));
      const nodes = q('nodes') ? q('nodes').split(',') : undefined;
      const est = await estimateCost(key, nodes);
      send(res, 200, { ...est, problem: providerProblems(readGraph(key), est.nodes.map((n) => n.id)) });
      return true;
    }
    case 'POST /pipeline/regenerate': {
      const r = await body<RegenerateRequest>(req);
      const key = pipelineKey(r.key ?? '');
      const g = readGraph(key);
      if (!Array.isArray(r.nodes) || !r.nodes.length) return (send(res, 400, { error: 'nodes: which provider nodes to regenerate' }), true);
      const problem = providerProblems(g, r.nodes);
      if (problem) return (send(res, 400, problem), true);
      // Re-check the cost here: the client's number must cover what this would cost now
      const est: CostEstimate = await estimateCost(key, r.nodes);
      if (typeof r.confirmUsd !== 'number' || !Number.isFinite(r.confirmUsd)) {
        return (send(res, 402, { error: 'regenerate costs money: send confirmUsd with the total the user confirmed', estimate: est }), true);
      }
      if (est.totalUsd > r.confirmUsd + 0.005) {
        return (send(res, 409, { error: `the estimate is now $${est.totalUsd.toFixed(2)}, more than the confirmed $${r.confirmUsd.toFixed(2)}`, estimate: est }), true);
      }
      if (!est.complete && !r.confirmUnknown) {
        return (send(res, 409, { error: "some of this cost couldn't be estimated: confirm with confirmUnknown", estimate: est }), true);
      }
      // The regenerated nodes and their downstream previews; output nodes would refuse unpinned variants anyway
      const targets = (gr: Graph) => [...downstream(gr, r.nodes)].filter((id) => !OUTPUT_NODES.includes(gr.nodes.find((n) => n.id === id)!.type));
      await stream(req, res, key, () => readGraph(key), targets, r.nodes);
      return true;
    }
    case 'POST /pipeline/pin': {
      const r = await body<{ key: string; node: string; variant: number; run?: string }>(req);
      const key = pipelineKey(r.key ?? '');
      try {
        send(res, 200, await exclusive(key, () => pin(key, r.node, Number(r.variant), r.run)));
      } catch (e) {
        send(res, 400, { error: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    case 'POST /pipeline/unpin': {
      const r = await body<{ key: string; node: string }>(req);
      const key = pipelineKey(r.key ?? '');
      await exclusive(key, () => unpin(key, r.node));
      send(res, 200, { ok: true });
      return true;
    }
    case 'GET /pipeline/file':
      serveFile(req, res, q('path'));
      return true;
  }
  return false;
}
