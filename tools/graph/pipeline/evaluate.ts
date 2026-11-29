import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inputsOf, nodeDef } from '../../../src/graph/nodes';
import { OUTPUT_NODES, OUTPUT_ROOTS, PROVIDER_NODES } from '../../../src/graph/pipeline-nodes';
import type { Graph, GraphNode } from '../../../src/graph/types';
import { ROOT, graphKey, loadGraphs, readGraph } from '../io';
import { defaultProvider, getProvider, listProviders, type Capability, type Png, type Provider } from '../providers';
import {
  NODE_CACHE,
  canonical,
  ensureDir,
  fileHash,
  pinnedDir,
  readPng,
  rel,
  scriptsHash,
  sha,
  variantsDir,
} from './store';
import { worker } from './worker';

// The asset pipeline evaluator. Walks a pipeline graph in dependency order and gives every node a value, reusing
// .graph-cache/ whenever a node's type, params and input contents are unchanged, so editing a downstream node never
// re-runs anything upstream of it. Model-backed nodes read their pinned result and call a provider only when listed
// in `regenerate`. Shared by the CLI, the MCP server and the editor's Vite plugin.

export type NodeStatus =
  | 'cached' // reused from .graph-cache (or an output file that already holds these pixels)
  | 'ran' // computed now (for a model node: the provider was called)
  | 'pinned' // a model node using its pinned result from art/generated/
  | 'unpinned' // a model node showing the variants of its last regenerate; pin one before it can ship
  | 'missing' // a model node that has never been generated for its current inputs
  | 'error'
  | 'skipped'; // an input failed or is missing

export interface OutputInfo {
  type: 'image' | 'text' | 'number' | 'palette';
  images?: string[]; // repo-relative PNG paths, one per variant (thumbnail-ready)
  text?: string;
  value?: number;
  colors?: string[];
}

export interface NodeResult {
  id: string;
  type: string;
  status: NodeStatus;
  error?: string;
  warnings: string[];
  hash?: string; // cache key (deterministic nodes) or pin hash (model nodes)
  outputs: Record<string, OutputInfo>;
  thumbnails: string[]; // repo-relative PNGs to show on the node
  written: string[]; // files an output node changed on disk
  provisional: string[]; // unpinned model nodes this result depends on
  costUsd?: number; // spent by this node in this evaluation
  ms: number;
}

export interface EvalOptions {
  nodes?: string[]; // only these nodes and what they depend on (default: the whole graph)
  regenerate?: string[]; // model nodes allowed to call their provider in this evaluation
  aseprite?: boolean; // write the .aseprite copies (default true); false skips them with a warning
  force?: boolean; // ignore the node cache and rewrite outputs (and .aseprite copies) even if unchanged
  onNode?: (r: NodeResult) => void; // progress, called as each node finishes
}

export interface EvalResult {
  graph: string; // "pipeline:<id>"
  ok: boolean; // no node errored and every output node wrote (or already held) its file
  order: string[];
  nodes: Record<string, NodeResult>;
  written: string[];
  costUsd: number;
}

// --- values flowing along edges ----------------------------------------------------------------------------------

type Value =
  | { type: 'image'; images: string[]; hashes: string[] } // absolute paths, one per variant
  | TextValue
  | { type: 'number'; value: number }
  | { type: 'palette'; colors: string[] };

// A level map travels as text (its Tiled JSON) with a picture of itself and a one-line summary, so the editor can
// show and pick maps by their look. Neither is part of the value's hash: the text is the content.
type TextValue = { type: 'text'; text: string; preview?: string; summary?: string };

const valueHash = (v: Value): string =>
  v.type === 'image' ? sha(v.hashes.join(',')) : v.type === 'text' ? sha(canonical({ type: 'text', text: v.text })) : sha(canonical(v));

interface Computed {
  outputs: Record<string, Value>;
  provisional: string[];
}

interface Input {
  value?: Value; // merged value of every edge into the socket (images concatenate)
  values: Value[]; // one per edge, in edge order
  hash: string;
  from: string[];
}

interface Ctx {
  graph: Graph;
  scripts: string;
  regenerate: Set<string>;
  opts: EvalOptions;
  values: Map<string, Computed>;
  results: Map<string, NodeResult>;
}

class NodeError extends Error {
  constructor(message: string, readonly status: NodeStatus = 'error') {
    super(message);
  }
}

// --- public entry points -------------------------------------------------------------------------------------------

export async function evaluateGraph(key: string, opts: EvalOptions = {}): Promise<EvalResult> {
  const graph = readGraph(key.includes(':') ? key : `pipeline:${key}`);
  return evaluate(graph, opts);
}

export async function evaluateAll(opts: Omit<EvalOptions, 'nodes'> = {}): Promise<EvalResult[]> {
  const out: EvalResult[] = [];
  for (const g of loadGraphs().filter((g) => g.kind === 'pipeline')) out.push(await evaluate(g, opts));
  return out;
}

export async function evaluate(graph: Graph, opts: EvalOptions = {}): Promise<EvalResult> {
  if (graph.kind !== 'pipeline') throw new Error(`${graphKey(graph)} is a ${graph.kind} graph, not a pipeline`);
  const order = topoOrder(graph, opts.nodes);
  const ctx: Ctx = {
    graph,
    scripts: scriptsHash(),
    regenerate: new Set(opts.regenerate ?? []),
    opts,
    values: new Map(),
    results: new Map(),
  };
  for (const id of opts.regenerate ?? []) {
    const n = graph.nodes.find((x) => x.id === id);
    if (!n) throw new Error(`regenerate: no node '${id}' in ${graphKey(graph)}`);
    if (!PROVIDER_NODES[n.type]) throw new Error(`regenerate: '${id}' (${n.type}) doesn't call a model`);
  }
  for (const id of order) {
    const node = graph.nodes.find((n) => n.id === id)!;
    const r = await runNode(ctx, node);
    ctx.results.set(id, r);
    opts.onNode?.(r);
  }
  const nodes = Object.fromEntries(ctx.results);
  const all = Object.values(nodes);
  return {
    graph: graphKey(graph),
    // A model node that was never generated is fine as long as nothing that ships depends on it
    ok: all.every((r) => r.status !== 'error' && (!OUTPUT_NODES.includes(r.type) || r.status === 'ran' || r.status === 'cached')),
    order,
    nodes,
    written: all.flatMap((r) => r.written),
    costUsd: all.reduce((s, r) => s + (r.costUsd ?? 0), 0),
  };
}

// --- graph walking -------------------------------------------------------------------------------------------------

export function topoOrder(graph: Graph, only?: string[]): string[] {
  const ids = new Set(graph.nodes.map((n) => n.id));
  for (const id of only ?? []) if (!ids.has(id)) throw new Error(`no node '${id}' in ${graphKey(graph)}`);
  const ups = new Map<string, string[]>();
  for (const e of graph.edges) ups.set(e.to[0], [...(ups.get(e.to[0]) ?? []), e.from[0]]);
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`cycle in ${graphKey(graph)}: ${[...path, id].join(' -> ')}`);
    state.set(id, 'visiting');
    for (const u of ups.get(id) ?? []) if (ids.has(u)) visit(u, [...path, id]);
    state.set(id, 'done');
    order.push(id);
  };
  for (const n of graph.nodes) if (!only || only.includes(n.id)) visit(n.id, []);
  return order;
}

async function runNode(ctx: Ctx, node: GraphNode): Promise<NodeResult> {
  const t0 = Date.now();
  const r: NodeResult = { id: node.id, type: node.type, status: 'ran', warnings: [], outputs: {}, thumbnails: [], written: [], provisional: [], ms: 0 };
  try {
    const def = nodeDef(node.type);
    if (!def || !def.kinds.includes('pipeline')) throw new NodeError(`unknown pipeline node type '${node.type}'`);
    const inputs: Record<string, Input> = {};
    const provisional = new Set<string>();
    for (const sock of inputsOf(node)) {
      const edges = ctx.graph.edges.filter((e) => e.to[0] === node.id && e.to[1] === sock.name);
      if (!edges.length) {
        if (!sock.optional) throw new NodeError(`input '${sock.name}' is not connected`);
        inputs[sock.name] = { hash: 'none', from: [], values: [] };
        continue;
      }
      const vals: Value[] = [];
      for (const e of edges) {
        const up = ctx.results.get(e.from[0]);
        const comp = ctx.values.get(e.from[0]);
        if (!up) throw new NodeError(`input '${sock.name}' comes from missing node '${e.from[0]}'`);
        const v = comp?.outputs[e.from[1]];
        if (!v) {
          const why = up.status === 'missing' ? 'is not generated yet' : up.status === 'skipped' ? 'is waiting too' : up.status === 'error' ? 'failed' : `has no output '${e.from[1]}'`;
          throw new NodeError(`waiting on '${e.from[0]}', which ${why}`, 'skipped');
        }
        comp!.provisional.forEach((p) => provisional.add(p));
        vals.push(v);
      }
      // A pick chooses among whole edges when they carry text (maps), so it gets them unmerged
      const merged = node.type === 'pick' && vals.some((v) => v.type !== 'image') ? undefined : mergeValues(vals, sock.name);
      const hash = merged ? valueHash(merged) : sha(vals.map(valueHash).join(','));
      inputs[sock.name] = { value: merged, values: vals, hash, from: edges.map((e) => e.from[0]) };
    }
    r.provisional = [...provisional];
    const comp = await HANDLERS[handlerFor(node.type)](ctx, node, inputs, r);
    comp.provisional = [...new Set([...comp.provisional, ...provisional])];
    r.provisional = comp.provisional;
    ctx.values.set(node.id, comp);
    for (const [name, v] of Object.entries(comp.outputs)) {
      r.outputs[name] = info(v);
      const pics = v.type === 'image' ? v.images : v.type === 'text' && v.preview ? [v.preview] : [];
      for (const p of pics.map(rel)) if (!r.thumbnails.includes(p)) r.thumbnails.push(p);
    }
  } catch (e) {
    r.status = e instanceof NodeError ? e.status : 'error';
    r.error = e instanceof Error ? e.message : String(e);
  }
  r.ms = Date.now() - t0;
  return r;
}

function handlerFor(type: string): string {
  if (HANDLERS[type]) return type;
  if (type.startsWith('op.')) return 'op';
  if (PROVIDER_NODES[type]) return 'model';
  return type;
}

function mergeValues(vals: Value[], socket: string): Value {
  if (vals.length === 1) return vals[0];
  if (vals.every((v) => v.type === 'image')) {
    const imgs = vals as Extract<Value, { type: 'image' }>[];
    return { type: 'image', images: imgs.flatMap((v) => v.images), hashes: imgs.flatMap((v) => v.hashes) };
  }
  throw new NodeError(`input '${socket}' can only take several edges of images`);
}

function info(v: Value): OutputInfo {
  switch (v.type) {
    case 'image':
      return { type: 'image', images: v.images.map(rel) };
    case 'text':
      // A map shows as its summary and picture; the full JSON is in the file it ships to
      return { type: 'text', text: v.summary ?? v.text, ...(v.preview ? { images: [rel(v.preview)] } : {}) };
    case 'number':
      return { type: 'number', value: v.value };
    case 'palette':
      return { type: 'palette', colors: v.colors };
  }
}

const img = (inp: Input | undefined, name: string) => {
  if (!inp?.value) throw new NodeError(`input '${name}' is not connected`);
  if (inp.value.type !== 'image') throw new NodeError(`input '${name}' needs an image`);
  return inp.value;
};

const textOf = (v: Value | undefined): string | undefined => {
  if (!v) return undefined;
  if (v.type === 'text') return v.text;
  if (v.type === 'number') return String(v.value);
  if (v.type === 'palette') return v.colors.join(' ');
  return v.images.map(rel).join(' ');
};

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(+v) ? +v : d);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

// --- the node cache ----------------------------------------------------------------------------------------------

interface Manifest {
  type: string;
  outputs: Record<string, StoredValue>;
}
type StoredValue = Exclude<Value, { type: 'image' }> | { type: 'image'; files: string[]; hashes: string[] };

function cacheKey(ctx: Ctx, node: GraphNode, inputs: Record<string, Input>, salt = ''): string {
  return sha(
    canonical({ t: node.type, p: node.params, i: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.hash])), s: ctx.scripts, x: salt }),
  ).slice(0, 32);
}

function loadCached(key: string): Record<string, Value> | undefined {
  const dir = join(NODE_CACHE, key);
  const mf = join(dir, 'manifest.json');
  if (!existsSync(mf)) return undefined;
  const m = JSON.parse(readFileSync(mf, 'utf8')) as Manifest;
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(m.outputs)) {
    if (v.type === 'image') {
      const images = v.files.map((f) => join(dir, f));
      if (!images.every((p) => existsSync(p))) return undefined;
      out[k] = { type: 'image', images, hashes: v.hashes };
    } else if (v.type === 'text' && v.preview) {
      const preview = join(dir, v.preview);
      if (!existsSync(preview)) return undefined;
      out[k] = { ...v, preview };
    } else out[k] = v;
  }
  return out;
}

// Runs `make` in a scratch dir and moves it into place, so an interrupted run never leaves a half-written cache entry
async function cached(
  ctx: Ctx,
  node: GraphNode,
  key: string,
  r: NodeResult,
  make: (dir: string) => Promise<Record<string, Value>>,
): Promise<Computed> {
  r.hash = key;
  const hit = !ctx.opts.force && loadCached(key);
  if (hit) {
    r.status = 'cached';
    return { outputs: hit, provisional: [] };
  }
  const final = join(NODE_CACHE, key);
  const tmp = ensureDir(join(NODE_CACHE, `${key}.tmp-${process.pid}-${Date.now()}`));
  try {
    const outputs = await make(tmp);
    const m: Manifest = { type: node.type, outputs: {} };
    for (const [k, v] of Object.entries(outputs)) {
      m.outputs[k] =
        v.type === 'image'
          ? { type: 'image', files: v.images.map((p) => p.slice(tmp.length + 1)), hashes: v.hashes }
          : v.type === 'text' && v.preview
            ? { ...v, preview: v.preview.startsWith(tmp) ? v.preview.slice(tmp.length + 1) : undefined }
            : v;
    }
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(m, null, 1));
    rmSync(final, { recursive: true, force: true });
    renameSync(tmp, final);
    r.status = 'ran';
    return { outputs: loadCached(key)!, provisional: [] };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const imageValue = (paths: string[]): Value => ({ type: 'image', images: paths, hashes: paths.map(fileHash) });

function isRgbaPng(path: string): boolean {
  const head = readFileSync(path).subarray(0, 29);
  // IHDR: bit depth 8, colour type 6 (RGBA), no interlace
  return head.length === 29 && head.readUInt32BE(12) === 0x49484452 && head[24] === 8 && head[25] === 6 && head[28] === 0;
}

const optImage = (inp: Input | undefined, name: string): string | undefined => {
  if (!inp?.value) return undefined;
  const v = img(inp, name);
  if (v.images.length !== 1) throw new NodeError(`input '${name}' gets ${v.images.length} variants; put a pick node in front`);
  return v.images[0];
};

const optText = (inp: Input | undefined): string | undefined => (inp?.value?.type === 'text' ? inp.value.text : undefined);

interface LevelResult {
  map: string;
  catalog: string | null;
  summary: string;
}

function levelOutputs(dir: string, res: LevelResult): Record<string, Value> {
  const preview = join(dir, 'preview.png');
  const out: Record<string, Value> = {
    map: { type: 'text', text: res.map, preview, summary: res.summary },
    preview: imageValue([preview]),
  };
  if (res.catalog !== null) {
    const blocks = Object.keys((JSON.parse(res.catalog) as { blocks: object }).blocks).length;
    out.catalog = { type: 'text', text: res.catalog, summary: `game catalog: ${blocks} blocks` };
  }
  return out;
}

// --- node behaviour ----------------------------------------------------------------------------------------------

type Handler = (ctx: Ctx, node: GraphNode, inputs: Record<string, Input>, r: NodeResult) => Promise<Computed>;

function parseArgs(node: GraphNode): unknown[] {
  const raw = node.params.args;
  if (raw === undefined || raw === '' || raw === null) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(String(raw));
    if (!Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new NodeError(`args must be a JSON array, got ${String(raw)}`);
  }
}

const draw: Handler = async (ctx, node, inputs, r) => {
  const module = str(node.params.module);
  const fn = str(node.params.function);
  if (!module || !fn) throw new NodeError('module and function are required');
  const args = parseArgs(node);
  return cached(ctx, node, cacheKey(ctx, node, inputs), r, async (dir) => {
    const out = join(dir, 'image-0.png');
    const res = await worker(ctx.scripts).call<{ catalog: string | null }>('draw', { module, function: fn, args, out });
    const outputs: Record<string, Value> = { image: imageValue([out]) };
    if (node.type === 'source.tilesheet') {
      if (res.catalog === null) throw new NodeError(`${module}.${fn}() returned a Sprite, not a TileSheet: use source.python`);
      outputs.catalog = { type: 'text', text: res.catalog };
    }
    return outputs;
  });
};

const HANDLERS: Record<string, Handler> = {
  'source.python': draw,
  'source.tilesheet': draw,

  'source.file': async (ctx, node, inputs, r) => {
    const path = str(node.params.path);
    const abs = resolve(ROOT, path);
    if (!path || !existsSync(abs)) throw new NodeError(`no file at '${path}'`);
    return cached(ctx, node, cacheKey(ctx, node, inputs, fileHash(abs)), r, async (dir) => {
      const out = join(dir, 'image-0.png');
      // 8-bit RGBA PNGs are taken as they are, so an Asset file at scale 1 ships the same bytes; anything else goes
      // through Pillow and becomes plain RGBA like everything else
      if (isRgbaPng(abs)) copyFileSync(abs, out);
      else await worker(ctx.scripts).call('image', { kind: 'crop', srcs: [abs], dst: out, params: { mode: 'rect' } });
      return { image: imageValue([out]) };
    });
  },

  'source.aseprite': async (ctx, node, inputs, r) => {
    const path = str(node.params.path);
    const abs = resolve(ROOT, path);
    if (!path.endsWith('.aseprite') || !existsSync(abs)) throw new NodeError(`no .aseprite file at '${path}'`);
    const params = { frame: num(node.params.frame), layer: str(node.params.layer) };
    return cached(ctx, node, cacheKey(ctx, node, inputs, fileHash(abs)), r, async (dir) => {
      const out = join(dir, 'image-0.png');
      await worker(ctx.scripts).call('read_aseprite', { src: abs, out, ...params });
      return { image: imageValue([out]) };
    });
  },

  'source.text': async (_ctx, node, _inputs, r) => {
    const path = str(node.params.path);
    const abs = resolve(ROOT, path);
    if (!path || !existsSync(abs)) throw new NodeError(`no file at '${path}'`);
    r.status = 'ran';
    return { outputs: { text: { type: 'text', text: readFileSync(abs, 'utf8') } }, provisional: [] };
  },

  'source.level': async (ctx, node, inputs, r) => {
    const module = str(node.params.module);
    const fn = str(node.params.function);
    if (!module || !fn) throw new NodeError('module and function are required');
    const args = parseArgs(node);
    const kit = optImage(inputs.kit, 'kit');
    const catalog = optText(inputs.catalog);
    // Rooms know their props by the id of the node that draws each one
    const sprites: Record<string, string> = {};
    const sp = inputs.sprites;
    sp?.values.forEach((v, i) => {
      if (v.type !== 'image' || v.images.length !== 1) throw new NodeError(`sprite '${sp.from[i]}' needs exactly one image`);
      if (sprites[sp.from[i]]) throw new NodeError(`two sprites come from '${sp.from[i]}'`);
      sprites[sp.from[i]] = v.images[0];
    });
    // The ids are part of the content: renaming a prop's node changes the room
    const salt = canonical(sp?.from ?? []);
    return cached(ctx, node, cacheKey(ctx, node, inputs, salt), r, async (dir) =>
      levelOutputs(
        dir,
        await worker(ctx.scripts).call<LevelResult>('level', {
          module,
          function: fn,
          args,
          name: str(node.params.name),
          kit,
          catalog,
          sprites,
          out_preview: join(dir, 'preview.png'),
        }),
      ),
    );
  },

  'source.sprite_fusion': async (ctx, node, inputs, r) => {
    const path = str(node.params.path);
    const abs = resolve(ROOT, path);
    if (!path.endsWith('.zip') || !existsSync(abs)) throw new NodeError(`no Sprite Fusion export (.zip) at '${path}'`);
    const name = str(node.params.name);
    if (!name) throw new NodeError('name is required (the file stem the game loads, e.g. street)');
    const kit = img(inputs.kit, 'kit');
    const catalog = optText(inputs.catalog);
    if (!catalog) throw new NodeError(`input 'catalog' is not connected`);
    return cached(ctx, node, cacheKey(ctx, node, inputs, fileHash(abs)), r, async (dir) =>
      levelOutputs(
        dir,
        await worker(ctx.scripts).call<LevelResult>('import_map', {
          src: abs,
          name,
          kit: kit.images[0],
          catalog,
          out_preview: join(dir, 'preview.png'),
        }),
      ),
    );
  },

  'op.tile_guide': async (ctx, node, inputs, r) => {
    const kit = img(inputs.image, 'image');
    const catalog = optText(inputs.catalog);
    if (!catalog) throw new NodeError(`input 'catalog' is not connected`);
    return cached(ctx, node, cacheKey(ctx, node, inputs), r, async (dir) => {
      const outs: string[] = [];
      for (let i = 0; i < kit.images.length; i++) {
        const out = join(dir, `image-${i}.png`);
        await worker(ctx.scripts).call('tile_guide', { src: kit.images[i], catalog, out, scale: num(node.params.scale, 3) });
        outs.push(out);
      }
      return { image: imageValue(outs) };
    });
  },

  'palette.spriteart': async (ctx, node, inputs, r) => {
    const only = str(node.params.only).split(',').map((s) => s.trim()).filter(Boolean);
    return cached(ctx, node, cacheKey(ctx, node, inputs), r, async () => {
      const { colors } = await worker(ctx.scripts).call<{ colors: Record<string, string> }>('palette');
      const keys = Object.keys(colors).filter((k) => !only.length || only.some((o) => k === o || k.startsWith(o)));
      if (!keys.length) throw new NodeError(`no palette keys match '${node.params.only}'`);
      return { palette: { type: 'palette', colors: keys.map((k) => colors[k]) } };
    });
  },

  'palette.custom': async (_ctx, node, _inputs, r) => {
    const colors = str(node.params.colors).match(/#[0-9a-fA-F]{6}\b/g) ?? [];
    if (!colors.length) throw new NodeError('no #rrggbb colours in the palette');
    r.status = 'ran';
    return { outputs: { palette: { type: 'palette', colors: colors.map((c) => c.toLowerCase()) } }, provisional: [] };
  },

  'text.prompt': async (_ctx, node, inputs, r) => {
    const text = str(node.params.template).replace(/\{([a-d])\}/g, (_m, k: string) => textOf(inputs[k]?.value) ?? '');
    r.status = 'ran';
    return { outputs: { text: { type: 'text', text } }, provisional: [] };
  },

  pick: async (_ctx, node, inputs, r) => {
    const vals = inputs.variants?.values ?? [];
    if (!vals.length) throw new NodeError(`input 'variants' is not connected`);
    const idx = inputs.index?.value?.type === 'number' ? inputs.index.value.value : num(node.params.picked);
    const check = (n: number) => {
      if (!Number.isInteger(idx) || idx < 0 || idx >= n) throw new NodeError(`picked ${idx}, but there are ${n} candidates (0-${n - 1})`);
    };
    r.status = 'ran';
    if (vals.every((v) => v.type === 'text')) {
      check(vals.length);
      return { outputs: { image: vals[idx] }, provisional: [] };
    }
    if (!vals.every((v) => v.type === 'image')) throw new NodeError('candidates must be all images or all texts');
    const v = img(inputs.variants, 'variants');
    check(v.images.length);
    return { outputs: { image: { type: 'image', images: [v.images[idx]], hashes: [v.hashes[idx]] } }, provisional: [] };
  },

  op: async (ctx, node, inputs, r) => {
    const kind = node.type.slice(3);
    const params: Record<string, unknown> = { ...node.params };
    const w = worker(ctx.scripts);
    return cached(ctx, node, cacheKey(ctx, node, inputs), r, async (dir) => {
      const outs: string[] = [];
      const run = async (srcs: string[], i: number) => {
        const dst = join(dir, `image-${i}.png`);
        await w.call('image', { kind, srcs, dst, params });
        outs.push(dst);
      };
      if (kind === 'sheet') {
        await run(img(inputs.frames, 'frames').images, 0);
      } else if (kind === 'compose') {
        const base = img(inputs.base, 'base');
        const over = img(inputs.overlay, 'overlay');
        if (over.images.length !== 1 && over.images.length !== base.images.length) {
          throw new NodeError(`overlay has ${over.images.length} variants; needs 1 or one per base variant (${base.images.length})`);
        }
        for (let i = 0; i < base.images.length; i++) await run([base.images[i], over.images[over.images.length === 1 ? 0 : i]], i);
      } else {
        if (kind === 'quantize') {
          const pal = inputs.palette?.value;
          if (pal?.type !== 'palette') throw new NodeError(`input 'palette' needs a palette`);
          params.palette = pal.colors;
        }
        const src = img(inputs.image, 'image');
        for (let i = 0; i < src.images.length; i++) await run([src.images[i]], i);
      }
      return { image: imageValue(outs) };
    });
  },

  'out.asset': async (ctx, node, inputs, r) => {
    const v = img(inputs.image, 'image');
    if (v.images.length !== 1) throw new NodeError(`gets ${v.images.length} variants; put a pick node in front`);
    refuseProvisional(ctx, node, r);
    const dst = outputPath(str(node.params.path));
    const scale = num(node.params.scale, 3);
    if (!Number.isInteger(scale) || scale < 1) throw new NodeError('scale must be a whole number >= 1');
    const w = worker(ctx.scripts);
    const res = await w.call<{ changed: boolean }>('write', { src: v.images[0], dst, scale_by: scale });
    if (res.changed || ctx.opts.force) r.written.push(rel(dst));
    const ase = str(node.params.aseprite);
    if (ase) {
      const aseAbs = resolve(ROOT, ase);
      if (!rel(aseAbs).startsWith('art/') || !ase.endsWith('.aseprite')) throw new NodeError(`aseprite path must be art/<name>.aseprite`);
      if (ctx.opts.aseprite === false) r.warnings.push(`skipped ${ase} (aseprite step off)`);
      else if (res.changed || ctx.opts.force || !existsSync(aseAbs)) {
        try {
          await w.call('aseprite', { src: v.images[0], dst: aseAbs });
          r.written.push(rel(aseAbs));
        } catch (e) {
          r.warnings.push(`couldn't write ${ase} through pixel-mcp (${(e as Error).message}); the PNG is fine, run npm run doctor`);
        }
      }
    }
    r.status = r.written.length ? 'ran' : 'cached';
    r.thumbnails.push(rel(dst));
    return { outputs: {}, provisional: [] };
  },

  'out.data': async (ctx, node, inputs, r) => {
    const t = inputs.text?.value;
    if (t?.type !== 'text') throw new NodeError(`input 'text' needs text`);
    refuseProvisional(ctx, node, r);
    const dst = outputPath(str(node.params.path));
    const res = await worker(ctx.scripts).call<{ changed: boolean }>('write_text', { text: t.text, dst });
    if (res.changed) r.written.push(rel(dst));
    r.status = r.written.length ? 'ran' : 'cached';
    if (t.preview) r.thumbnails.push(rel(t.preview));
    return { outputs: {}, provisional: [] };
  },

  model: async (ctx, node, inputs, r) => runModel(ctx, node, inputs, r),
};

function refuseProvisional(ctx: Ctx, node: GraphNode, r: NodeResult) {
  if (r.provisional.length) {
    throw new NodeError(`won't ship unpinned output: pin a variant of ${r.provisional.map((p) => `'${p}'`).join(', ')} first`);
  }
  void ctx;
  void node;
}

export function outputPath(path: string): string {
  const abs = resolve(ROOT, path);
  const r = rel(abs);
  if (!path || r.startsWith('..') || !OUTPUT_ROOTS.some((root) => r.startsWith(root))) {
    throw new NodeError(`output path '${path}' must be under ${OUTPUT_ROOTS.join(' or ')}`);
  }
  return abs;
}

// --- model nodes: pinned results, variants and regenerate -------------------------------------------------------

export interface Sidecar {
  graph: string;
  node: string;
  hash: string;
  provider: string;
  model: string;
  prompt?: string;
  negative?: string;
  system?: string;
  seed?: number;
  width?: number;
  height?: number;
  costUsd?: number;
  date: string;
  run?: string;
  variant?: number;
  result?: { best: number; reasoning: string }; // vision.rank
}

interface RunRecord extends Omit<Sidecar, 'variant'> {
  count: number;
  texts?: string[]; // llm.text
  results?: { best: number; reasoning: string }[]; // vision.rank
  files: string[]; // images, relative to the run dir
}

// The pin hash: what the result depends on. `count` is left out so asking for more variants keeps the pin.
export function pinHash(node: GraphNode, inputs: Record<string, Input>): string {
  const params = { ...node.params };
  delete params.count;
  return sha(canonical({ t: node.type, p: params, i: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.hash])) })).slice(0, 16);
}

function pinnedFiles(graph: string, node: string, hash: string) {
  const dir = pinnedDir(graph, node);
  return { dir, png: join(dir, `${hash}.png`), txt: join(dir, `${hash}.txt`), json: join(dir, `${hash}.json`) };
}

function latestRun(graph: string, node: string, hash: string): { dir: string; rec: RunRecord } | undefined {
  const runs = listRuns(graph, node, hash);
  return runs[runs.length - 1];
}

function listRuns(graph: string, node: string, hash: string): { dir: string; rec: RunRecord }[] {
  const base = variantsDir(graph, node, hash);
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .sort()
    .filter((d) => existsSync(join(base, d, 'run.json')))
    .map((d) => ({ dir: join(base, d), rec: JSON.parse(readFileSync(join(base, d, 'run.json'), 'utf8')) as RunRecord }));
}

function runOutputs(meta: (typeof PROVIDER_NODES)[string], dir: string, rec: RunRecord): Record<string, Value> {
  if (meta.result === 'image') return { image: imageValue(rec.files.map((f) => join(dir, f))) };
  if (meta.result === 'text') return { text: { type: 'text', text: rec.texts?.[0] ?? '' } };
  const res = rec.results?.[0] ?? { best: 0, reasoning: '' };
  return { best: { type: 'number', value: res.best }, reasoning: { type: 'text', text: res.reasoning } };
}

async function runModel(ctx: Ctx, node: GraphNode, inputs: Record<string, Input>, r: NodeResult): Promise<Computed> {
  const meta = PROVIDER_NODES[node.type];
  const g = ctx.graph.id;
  const hash = pinHash(node, inputs);
  r.hash = hash;
  const pin = pinnedFiles(g, node.id, hash);

  if (ctx.regenerate.has(node.id)) {
    const { dir, rec } = await callProvider(ctx, node, inputs, hash);
    r.status = 'ran';
    r.costUsd = rec.costUsd;
    return { outputs: runOutputs(meta, dir, rec), provisional: [node.id] };
  }
  if (existsSync(pin.json)) {
    const side = JSON.parse(readFileSync(pin.json, 'utf8')) as Sidecar;
    r.status = 'pinned';
    if (meta.result === 'image') return { outputs: { image: imageValue([pin.png]) }, provisional: [] };
    if (meta.result === 'text') return { outputs: { text: { type: 'text', text: readFileSync(pin.txt, 'utf8') } }, provisional: [] };
    const res = side.result ?? { best: 0, reasoning: '' };
    return { outputs: { best: { type: 'number', value: res.best }, reasoning: { type: 'text', text: res.reasoning } }, provisional: [] };
  }
  const last = latestRun(g, node.id, hash);
  if (last) {
    r.status = 'unpinned';
    r.warnings.push(`showing ${last.rec.count} unpinned variant(s) from ${last.rec.date}; pin one to ship it`);
    return { outputs: runOutputs(meta, last.dir, last.rec), provisional: [node.id] };
  }
  throw new NodeError('not generated yet — run with regenerate', 'missing');
}

function resolveProvider(node: GraphNode, cap: Capability): Provider {
  const id = str(node.params.provider);
  return id ? getProvider(id, cap) : defaultProvider(cap);
}

function promptOf(node: GraphNode, inputs: Record<string, Input>): string {
  const fromInput = textOf(inputs.prompt?.value);
  const own = str(node.params.prompt);
  const p = [fromInput, own].filter((s) => s && s.trim()).join('\n\n');
  if (!p) throw new NodeError('needs a prompt (param or input)');
  return p;
}

const RANK_SYSTEM =
  'You judge pixel-art game sprites. You are shown candidate images in order, numbered from 0. Answer with one JSON object: {"best": <index>, "ranking": [<indices best first>], "reasoning": "<two or three sentences>"}.';

async function callProvider(ctx: Ctx, node: GraphNode, inputs: Record<string, Input>, hash: string): Promise<{ dir: string; rec: RunRecord }> {
  const meta = PROVIDER_NODES[node.type];
  const provider = resolveProvider(node, meta.capability);
  const model = str(node.params.model) || provider.models[meta.capability]?.[0] || '';
  const run = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '') + '-' + Math.random().toString(36).slice(2, 6);
  const dir = ensureDir(join(variantsDir(ctx.graph.id, node.id, hash), run));
  const rec: RunRecord = { graph: ctx.graph.id, node: node.id, hash, provider: provider.id, model, date: new Date().toISOString(), run, count: 1, files: [] };

  if (meta.result === 'image') {
    const req = {
      model,
      prompt: promptOf(node, inputs),
      negative: str(node.params.negative) || undefined,
      width: num(node.params.width, 1024),
      height: num(node.params.height, 1024),
      count: Math.max(1, num(node.params.count, 1)),
      seed: num(node.params.seed) || undefined,
      transparent: node.params.transparent !== false,
      references: inputs.references?.value?.type === 'image' ? inputs.references.value.images.map(readPng) : undefined,
    };
    Object.assign(rec, { prompt: req.prompt, negative: req.negative, seed: req.seed, width: req.width, height: req.height, count: req.count });
    let res: { images: Png[]; usage: { costUsd?: number; model: string } };
    if (node.type === 'source.llm_edit') {
      if (!provider.editImage) throw new NodeError(`${provider.id} can't edit images`);
      const base = img(inputs.image, 'image');
      const mask = inputs.mask?.value?.type === 'image' ? readPng(inputs.mask.value.images[0]) : undefined;
      res = await provider.editImage({ ...req, image: readPng(base.images[0]), mask });
    } else {
      if (!provider.generateImage) throw new NodeError(`${provider.id} can't generate images`);
      res = await provider.generateImage(req);
    }
    res.images.forEach((im, i) => {
      writeFileSync(join(dir, `v${i}.png`), im.data);
      rec.files.push(`v${i}.png`);
    });
    rec.count = res.images.length;
    rec.costUsd = res.usage.costUsd;
    rec.model = res.usage.model || model;
  } else if (meta.result === 'text') {
    if (!provider.text) throw new NodeError(`${provider.id} can't write text`);
    const prompt = promptOf(node, inputs);
    const system = str(node.params.system) || undefined;
    const res = await provider.text({ model, system, prompt, maxTokens: num(node.params.maxTokens, 600), temperature: num(node.params.temperature, 0.7) });
    Object.assign(rec, { prompt, system, texts: [res.text.trim()], costUsd: res.usage.costUsd, model: res.usage.model || model });
  } else {
    if (!provider.vision) throw new NodeError(`${provider.id} can't look at images`);
    const v = img(inputs.variants, 'variants');
    const criteria = [textOf(inputs.criteria?.value), str(node.params.criteria)].filter((s) => s && s.trim()).join('\n');
    const prompt = `There are ${v.images.length} candidates (0-${v.images.length - 1}). Criteria:\n${criteria || 'the best game sprite'}`;
    const res = await provider.vision({ model, system: RANK_SYSTEM, prompt, images: v.images.map(readPng), json: true });
    const parsed = parseRank(res.text, v.images.length);
    Object.assign(rec, { prompt, results: [parsed], costUsd: res.usage.costUsd, model: res.usage.model || model });
  }
  writeFileSync(join(dir, 'run.json'), JSON.stringify(rec, null, 2) + '\n');
  return { dir, rec };
}

function parseRank(text: string, n: number): { best: number; reasoning: string } {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new NodeError(`vision model didn't answer with JSON: ${text.slice(0, 200)}`);
  const o = JSON.parse(m[0]) as { best?: unknown; reasoning?: unknown };
  const best = Number(o.best);
  if (!Number.isInteger(best) || best < 0 || best >= n) throw new NodeError(`vision model picked ${String(o.best)} of ${n}`);
  return { best, reasoning: String(o.reasoning ?? '') };
}

// --- variants, pins and cost -------------------------------------------------------------------------------------

export interface VariantRun {
  run: string;
  date: string;
  provider: string;
  model: string;
  prompt?: string;
  costUsd?: number;
  variants: { index: number; image?: string; text?: string; result?: { best: number; reasoning: string } }[];
}

export interface VariantList {
  node: string;
  hash: string; // current pin hash; runs are for these exact inputs and params
  pinned?: { file: string; sidecar: Sidecar };
  runs: VariantRun[]; // oldest first
}

async function modelNode(key: string, nodeId: string): Promise<{ graph: Graph; node: GraphNode; result: NodeResult }> {
  const graph = readGraph(key.includes(':') ? key : `pipeline:${key}`);
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`no node '${nodeId}' in ${graphKey(graph)}`);
  if (!PROVIDER_NODES[node.type]) throw new Error(`'${nodeId}' (${node.type}) isn't a model node`);
  const res = await evaluate(graph, { nodes: [nodeId] });
  const result = res.nodes[nodeId];
  if (!result.hash) throw new Error(`'${nodeId}' can't be resolved: ${result.error}`);
  return { graph, node, result };
}

export async function listVariants(key: string, nodeId: string): Promise<VariantList> {
  const { graph, node, result } = await modelNode(key, nodeId);
  const hash = result.hash!;
  const pin = pinnedFiles(graph.id, nodeId, hash);
  const meta = PROVIDER_NODES[node.type];
  const out: VariantList = { node: nodeId, hash, runs: [] };
  if (existsSync(pin.json)) {
    out.pinned = { file: rel(meta.result === 'image' ? pin.png : meta.result === 'text' ? pin.txt : pin.json), sidecar: JSON.parse(readFileSync(pin.json, 'utf8')) };
  }
  for (const { dir, rec } of listRuns(graph.id, nodeId, hash)) {
    const n = meta.result === 'image' ? rec.files.length : 1;
    out.runs.push({
      run: rec.run!,
      date: rec.date,
      provider: rec.provider,
      model: rec.model,
      prompt: rec.prompt,
      costUsd: rec.costUsd,
      variants: Array.from({ length: n }, (_, i) => ({
        index: i,
        image: meta.result === 'image' ? rel(join(dir, rec.files[i])) : undefined,
        text: rec.texts?.[i],
        result: rec.results?.[i],
      })),
    });
  }
  return out;
}

// Promote one variant of a run (default: the latest run for the node's current inputs) to art/generated/. Replaces
// the node's earlier pins: git keeps the history.
export async function pin(key: string, nodeId: string, variant: number, run?: string): Promise<{ file: string; sidecar: string }> {
  const { graph, node } = await modelNode(key, nodeId);
  const list = await listVariants(key, nodeId);
  const r = run ? list.runs.find((x) => x.run === run) : list.runs[list.runs.length - 1];
  if (!r) throw new Error(`no ${run ? `run '${run}'` : 'generated variants'} for '${nodeId}' with its current inputs — regenerate first`);
  const v = r.variants[variant];
  if (!v) throw new Error(`run ${r.run} has variants 0-${r.variants.length - 1}, not ${variant}`);
  const meta = PROVIDER_NODES[node.type];
  const files = pinnedFiles(graph.id, nodeId, list.hash);
  rmSync(files.dir, { recursive: true, force: true });
  ensureDir(files.dir);
  const runDir = join(variantsDir(graph.id, nodeId, list.hash), r.run);
  const rec = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as RunRecord;
  let file = files.json;
  if (meta.result === 'image') copyFileSync(join(runDir, rec.files[variant]), (file = files.png));
  if (meta.result === 'text') writeFileSync((file = files.txt), (rec.texts?.[variant] ?? '') + '\n');
  const { count: _count, texts: _texts, results, files: _files, ...base } = rec;
  const side: Sidecar = { ...base, variant, result: results?.[variant] };
  writeFileSync(files.json, JSON.stringify(side, null, 2) + '\n');
  return { file: rel(file), sidecar: rel(files.json) };
}

export async function unpin(key: string, nodeId: string): Promise<void> {
  const graph = readGraph(key.includes(':') ? key : `pipeline:${key}`);
  rmSync(pinnedDir(graph.id, nodeId), { recursive: true, force: true });
}

export interface CostEstimate {
  nodes: { id: string; type: string; capability: Capability; provider?: string; model?: string; count: number; usd?: number; note?: string }[];
  totalUsd: number;
  complete: boolean; // false when some provider couldn't estimate
}

// What a regenerate of these nodes (default: every model node in the graph) would cost. Doesn't need keys.
export async function estimateCost(key: string, nodes?: string[]): Promise<CostEstimate> {
  const graph = readGraph(key.includes(':') ? key : `pipeline:${key}`);
  const targets = graph.nodes.filter((n) => PROVIDER_NODES[n.type] && (!nodes || nodes.includes(n.id)));
  const out: CostEstimate = { nodes: [], totalUsd: 0, complete: true };
  for (const n of targets) {
    const cap = PROVIDER_NODES[n.type].capability;
    const id = str(n.params.provider);
    const p = id ? listProviders(cap).find((x) => x.id === id) : listProviders(cap).find((x) => x.available()) ?? listProviders(cap)[0];
    const count = PROVIDER_NODES[n.type].result === 'image' ? Math.max(1, num(n.params.count, 1)) : 1;
    const row: CostEstimate['nodes'][number] = { id: n.id, type: n.type, capability: cap, count };
    if (!p) {
      row.note = `no provider registered for ${cap}${id ? ` named '${id}'` : ''}`;
      out.complete = false;
    } else {
      row.provider = p.id;
      row.model = str(n.params.model) || p.models[cap]?.[0];
      const req =
        PROVIDER_NODES[n.type].result === 'image'
          ? { model: row.model, prompt: str(n.params.prompt), width: num(n.params.width, 1024), height: num(n.params.height, 1024), count }
          : PROVIDER_NODES[n.type].result === 'rank'
            ? { model: row.model, prompt: str(n.params.criteria), images: [] }
            : { model: row.model, prompt: str(n.params.prompt) + str(n.params.system), maxTokens: num(n.params.maxTokens, 600) };
      row.usd = p.estimate?.(cap, req);
      if (row.usd === undefined) out.complete = false;
      else out.totalUsd += row.usd;
      if (!p.available()) row.note = `needs ${p.envKeys.join(' or ')} in .env.local`;
    }
    out.nodes.push(row);
  }
  return out;
}
