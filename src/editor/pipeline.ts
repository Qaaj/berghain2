import { useSyncExternalStore } from 'react';
import { PROVIDER_NODES, OUTPUT_NODES } from '../graph/pipeline-nodes';
import type { Graph } from '../graph/types';
import { getState as editorState, save, toast } from './store';

// Pipeline results in the editor: what each node of the open pipeline last evaluated to (thumbnails, text, palettes,
// status), streamed from the dev server's /__graph/pipeline/ routes (tools/graph/pipeline-routes.ts). Param edits
// re-run the edited node and what's downstream of it, never a provider; Generate asks for the cost first.

export type NodeStatus = 'cached' | 'ran' | 'pinned' | 'unpinned' | 'missing' | 'error' | 'skipped';

export interface OutputInfo {
  type: 'image' | 'text' | 'number' | 'palette';
  images?: string[];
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
  hash?: string;
  outputs: Record<string, OutputInfo>;
  thumbnails: string[];
  written: string[];
  provisional: string[];
  costUsd?: number;
  ms: number;
  v: number; // arrival sequence, to restart the "fresh" animation and bust thumbnails that change in place
  target: boolean; // one of the nodes the run was asked for (not just something it needed)
}

export interface Sidecar {
  provider: string;
  model: string;
  prompt?: string;
  seed?: number;
  costUsd?: number;
  date: string;
  run?: string;
  variant?: number;
  width?: number;
  height?: number;
  result?: { best: number; reasoning: string };
}

export interface VariantRun {
  run: string;
  date: string;
  provider: string;
  model: string;
  prompt?: string;
  costUsd?: number;
  seed?: number;
  variants: { index: number; image?: string; text?: string; result?: { best: number; reasoning: string } }[];
}

export interface VariantList {
  node: string;
  hash: string;
  pinned?: { file: string; sidecar: Sidecar };
  runs: VariantRun[];
}

export interface CostEstimate {
  nodes: { id: string; type: string; capability: string; provider?: string; model?: string; count: number; usd?: number; note?: string }[];
  totalUsd: number;
  complete: boolean;
  problem: { error: string; hint: string } | null;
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

export type GenState =
  | { phase: 'estimating' }
  | { phase: 'confirm'; estimate: CostEstimate }
  | { phase: 'running' }
  | { phase: 'error'; error: string; hint?: string };

export interface PState {
  key: string | null;
  results: Record<string, NodeResult>;
  running: Record<string, true>; // targets of the run in flight that haven't reported yet
  busy: number;
  last: (RunSummary & { label: string; at: number }) | null;
  variants: Record<string, VariantList>;
  gen: Record<string, GenState>;
  pending: { usd: number; nodes: string[]; complete: boolean } | null; // what generating the never-generated nodes costs
}

let state: PState = { key: null, results: {}, running: {}, busy: 0, last: null, variants: {}, gen: {}, pending: null };
const listeners = new Set<() => void>();

export function pipelineState() {
  return state;
}

function set(patch: Partial<PState> | ((s: PState) => Partial<PState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const l of listeners) l();
}

export function usePipeline<T>(sel: (s: PState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}

let seq = 0;

// Thumbnail URL. Node-cache paths are content-addressed; anything else can change in place, so carry the version.
export function fileUrl(path: string, v = 0) {
  const bust = path.startsWith('.graph-cache/nodes/') ? '' : `&v=${v}`;
  return `/__graph/pipeline/file?path=${encodeURIComponent(path)}${bust}`;
}

// --- streaming runs ------------------------------------------------------------------------------------------------

interface StreamHandlers {
  start?: (d: { targets: string[] }) => void;
  node?: (d: Omit<NodeResult, 'v' | 'target'>) => void;
  done?: (d: { summary: RunSummary }) => void;
  fail?: (d: { error: string }) => void;
}

// POST that answers with server-sent events (or a JSON error before the stream starts)
async function sse(path: string, body: unknown, on: StreamHandlers, signal?: AbortSignal): Promise<{ error?: string; hint?: string } | void> {
  const res = await fetch(`/__graph${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    const data = (await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }))) as { error?: string; hint?: string };
    return data.error ? data : { error: `${path}: ${res.status}` };
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = chunk.match(/^event: (.*)$/m)?.[1];
      const data = chunk.match(/^data: (.*)$/m)?.[1];
      if (!ev || data === undefined) continue;
      (on as Record<string, ((d: unknown) => void) | undefined>)[ev]?.(JSON.parse(data));
    }
  }
}

let previewAbort: AbortController | null = null;

export interface RunOptions {
  label: string;
  nodes?: string[];
  downstreamOf?: string[];
  outputs?: boolean; // default: false for previews, true for explicit runs
  preview?: boolean; // leave the output nodes out (nothing under public/assets is written)
  supersede?: boolean; // cancel the previous superseding run if it is still queued (auto-runs while typing)
}

export async function runPipeline(o: RunOptions): Promise<RunSummary | undefined> {
  const s = editorState();
  const key = s.openKey;
  if (!key || !s.graph || s.graph.kind !== 'pipeline') return;
  const graph: Graph = s.graph;
  let ctl: AbortController | undefined;
  if (o.supersede) {
    previewAbort?.abort();
    ctl = previewAbort = new AbortController();
  }
  let targets = new Set<string>();
  let summary: RunSummary | undefined;
  set((p) => ({ busy: p.busy + 1 }));
  try {
    const err = await sse(
      '/pipeline/run',
      { key, graph, nodes: o.nodes, downstreamOf: o.downstreamOf, outputs: o.outputs ?? !o.preview },
      {
        start: (d) => {
          targets = new Set(d.targets);
          if (state.key === key) set((p) => ({ running: { ...p.running, ...Object.fromEntries(d.targets.map((t) => [t, true as const])) } }));
        },
        node: (r) => accept(key, r, targets),
        done: (d) => {
          summary = d.summary;
          if (state.key === key) set({ last: { ...d.summary, label: o.label, at: Date.now() } });
        },
        fail: (d) => toast(`Pipeline run failed: ${d.error}`, 'error'),
      },
      ctl?.signal,
    );
    if (err) toast(`${err.error}${err.hint ? ` ${err.hint}` : ''}`, 'error');
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast(`Pipeline run failed: ${e instanceof Error ? e.message : e}`, 'error');
  } finally {
    set((p) => {
      const running = { ...p.running };
      for (const t of targets) delete running[t];
      return { busy: p.busy - 1, running };
    });
    if (previewAbort === ctl) previewAbort = null;
  }
  if (state.key === key) void refreshPending();
  return summary;
}

// Upstream nodes come back too (normally from the cache, so they read "cached"); only the run's targets flash
function accept(key: string, r: Omit<NodeResult, 'v' | 'target'>, targets: Set<string>) {
  if (state.key !== key) return;
  const running = { ...state.running };
  delete running[r.id];
  set((p) => ({ results: { ...p.results, [r.id]: { ...r, v: ++seq, target: targets.has(r.id) } }, running }));
  if (PROVIDER_NODES[r.type] && r.status !== 'error' && r.status !== 'skipped') void loadVariants(r.id);
}

// --- model nodes ---------------------------------------------------------------------------------------------------

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/__graph${path}`, init);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(data.error ?? `${path}: ${res.status}`), { data });
  return data;
}
const post = <T>(path: string, body: unknown) => json<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function loadVariants(node: string) {
  const key = state.key;
  // Variants are looked up on the saved graph; a node that only exists in the working copy has none
  if (!key || !editorState().graphs[key]?.nodes.some((n) => n.id === node)) return;
  try {
    const list = await json<VariantList>(`/pipeline/variants?key=${encodeURIComponent(key)}&node=${encodeURIComponent(node)}`);
    if (state.key === key) set((p) => ({ variants: { ...p.variants, [node]: list } }));
  } catch {
    // an input isn't resolvable yet: no variants to show
  }
}

// Model calls work on the saved graph (pins are keyed by its params), so save unsaved edits first
async function saved(): Promise<boolean> {
  if (!editorState().dirty) return true;
  await save();
  return !editorState().dirty;
}

function setGen(node: string, g: GenState | null) {
  set((p) => {
    const gen = { ...p.gen };
    if (g) gen[node] = g;
    else delete gen[node];
    return { gen };
  });
}

// Step 1 of Generate: the cost, for the user to confirm
export async function requestGenerate(node: string) {
  const key = state.key;
  if (!key) return;
  setGen(node, { phase: 'estimating' });
  if (!(await saved())) return setGen(node, { phase: 'error', error: 'Save the graph first: the pin is keyed by its saved params.' });
  try {
    const est = await json<CostEstimate>(`/pipeline/estimate?key=${encodeURIComponent(key)}&nodes=${encodeURIComponent(node)}`);
    if (est.problem) return setGen(node, { phase: 'error', error: est.problem.error, hint: est.problem.hint });
    setGen(node, { phase: 'confirm', estimate: est });
  } catch (e) {
    setGen(node, { phase: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

export const cancelGenerate = (node: string) => setGen(node, null);

// Step 2: call the provider. The server re-checks the estimate against the confirmed total.
export async function confirmGenerate(node: string) {
  const key = state.key;
  const g = state.gen[node];
  if (!key || g?.phase !== 'confirm') return;
  const { estimate } = g;
  setGen(node, { phase: 'running' });
  let targets = new Set<string>();
  set((p) => ({ busy: p.busy + 1, running: { ...p.running, [node]: true } }));
  try {
    const err = await sse(
      '/pipeline/regenerate',
      { key, nodes: [node], confirmUsd: estimate.totalUsd, confirmUnknown: !estimate.complete },
      {
        start: (d) => {
          targets = new Set(d.targets);
          set((p) => ({ running: { ...p.running, ...Object.fromEntries(d.targets.map((t) => [t, true as const])) } }));
        },
        node: (r) => accept(key, r, targets),
        done: (d) => {
          set({ last: { ...d.summary, label: `generate ${node}`, at: Date.now() } });
          const r = state.results[node];
          if (r?.status === 'error') setGen(node, { phase: 'error', error: r.error ?? 'failed' });
          else setGen(node, null);
        },
        fail: (d) => setGen(node, { phase: 'error', error: d.error }),
      },
    );
    if (err) setGen(node, { phase: 'error', error: err.error ?? 'failed', hint: err.hint });
  } catch (e) {
    setGen(node, { phase: 'error', error: e instanceof Error ? e.message : String(e) });
  } finally {
    set((p) => {
      const running = { ...p.running };
      for (const t of [node, ...targets]) delete running[t];
      return { busy: p.busy - 1, running };
    });
  }
  await loadVariants(node);
  void refreshPending();
}

// Promote a variant to art/generated/, then re-run what's downstream with it
export async function pinVariant(node: string, variant: number, run: string) {
  const key = state.key;
  if (!key) return;
  if (!(await saved())) return;
  try {
    const r = await post<{ file: string; sidecar: string }>('/pipeline/pin', { key, node, variant, run });
    toast(`Pinned ${node} v${variant} → ${r.file}`);
  } catch (e) {
    return toast(`Couldn't pin: ${e instanceof Error ? e.message : e}`, 'error');
  }
  await runPipeline({ label: `pin ${node}`, downstreamOf: [node], preview: true });
}

export async function unpinNode(node: string) {
  const key = state.key;
  if (!key) return;
  await post('/pipeline/unpin', { key, node });
  toast(`Unpinned ${node}`);
  await runPipeline({ label: `unpin ${node}`, downstreamOf: [node], preview: true });
}

// The cost of generating every model node that has never been generated for its current inputs
async function refreshPending() {
  const key = state.key;
  const ids = Object.values(state.results)
    .filter((r) => PROVIDER_NODES[r.type] && r.status === 'missing')
    .map((r) => r.id);
  if (!key || !ids.length) return set({ pending: null });
  try {
    const est = await json<CostEstimate>(`/pipeline/estimate?key=${encodeURIComponent(key)}&nodes=${ids.map(encodeURIComponent).join(',')}`);
    if (state.key === key) set({ pending: { usd: est.totalUsd, nodes: ids, complete: est.complete } });
  } catch {
    set({ pending: null });
  }
}

// --- explicit runs (toolbar) ---------------------------------------------------------------------------------------

export async function runGraph() {
  if (!(await saved())) return;
  const s = await runPipeline({ label: 'run graph' });
  if (s) toast(`Ran graph: ${describe(s)}`, s.errors ? 'error' : 'info');
}

export async function runSelected() {
  const sel = editorState().selected;
  if (!sel.length) return;
  if (!(await saved())) return;
  const s = await runPipeline({ label: `run ${sel.length} selected`, nodes: sel });
  if (s) toast(`Ran selection: ${describe(s)}`, s.errors ? 'error' : 'info');
}

export function describe(s: RunSummary) {
  const parts = [`${s.ran} ran`, `${s.cached} cached`];
  if (s.pinned) parts.push(`${s.pinned} pinned`);
  if (s.missing) parts.push(`${s.missing} not generated`);
  if (s.skipped) parts.push(`${s.skipped} waiting`);
  if (s.errors) parts.push(`${s.errors} failed`);
  parts.push(`${s.written.length} file${s.written.length === 1 ? '' : 's'} written`);
  return parts.join(' · ');
}

// --- following the editor ------------------------------------------------------------------------------------------

// Nodes whose result an edit can change: changed params or type, new nodes, and the targets of added/removed edges
function changedNodes(a: Graph, b: Graph): string[] {
  const out = new Set<string>();
  const before = new Map(a.nodes.map((n) => [n.id, n]));
  for (const n of b.nodes) {
    const o = before.get(n.id);
    if (!o || o.type !== n.type || JSON.stringify(o.params) !== JSON.stringify(n.params)) out.add(n.id);
  }
  const ek = (e: Graph['edges'][number]) => `${e.from.join('.')}>${e.to.join('.')}`;
  const ea = new Set(a.edges.map(ek));
  const eb = new Set(b.edges.map(ek));
  for (const e of b.edges) if (!ea.has(ek(e))) out.add(e.to[0]);
  for (const e of a.edges) if (!eb.has(ek(e))) out.add(e.to[0]);
  const ids = new Set(b.nodes.map((n) => n.id));
  return [...out].filter((id) => ids.has(id));
}

let prev: Graph | null = null;
let timer = 0;
let pendingIds = new Set<string>();

export function followEditor(subscribe: (l: () => void) => () => void) {
  return subscribe(() => {
    const s = editorState();
    if (s.openKey !== state.key) {
      previewAbort?.abort();
      clearTimeout(timer);
      pendingIds = new Set();
      prev = s.graph;
      set({ key: s.openKey, results: {}, running: {}, last: null, variants: {}, gen: {}, pending: null });
      // Opening a pipeline previews everything except the output nodes: nothing under public/assets is written
      if (s.graph?.kind === 'pipeline') void runPipeline({ label: 'open', preview: true });
      return;
    }
    if (!s.graph || s.graph === prev || s.graph.kind !== 'pipeline') return;
    const changed = prev ? changedNodes(prev, s.graph) : [];
    prev = s.graph;
    if (!changed.length) return;
    changed.forEach((id) => pendingIds.add(id));
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const ids = [...pendingIds];
      pendingIds = new Set();
      void runPipeline({ label: 'auto', downstreamOf: ids, preview: true, supersede: true });
    }, 450);
  });
}

export const isProviderNode = (type: string) => !!PROVIDER_NODES[type];
export const isOutputNode = (type: string) => OUTPUT_NODES.includes(type);
export const providerMeta = (type: string) => PROVIDER_NODES[type];
