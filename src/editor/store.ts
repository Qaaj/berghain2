import { useSyncExternalStore } from 'react';
import type { Graph, GraphKind, Registry } from '../graph/types';
import { api, type Localisation } from './api';
import { merge3, takeTheirs, type Conflict } from './merge';

// Editor state: every graph as last loaded/saved (the merge base), the open graph's working copy with undo/redo, the
// registry and localisation. One small external store read through useEditor(selector).

export interface Focus {
  key: string;
  node: string;
  n: number; // bump to re-trigger the same focus
}

export interface SimMark {
  key: string;
  node: string;
}

export interface State {
  ready: boolean;
  error?: string;
  graphs: Record<string, Graph>; // disk versions
  registry: Registry;
  loc: Localisation;
  lang: 'en' | 'de';
  openKey: string | null;
  graph: Graph | null; // working copy of openKey
  undo: Graph[];
  redo: Graph[];
  dirty: boolean;
  selected: string[];
  conflicts: Conflict[];
  focus: Focus | null;
  sim: SimMark[]; // nodes the simulator is at
  toast: { text: string; kind: 'info' | 'error'; n: number } | null;
  panel: 'problems' | 'refs' | 'simulate' | 'draft' | 'registry' | 'graph';
  registrySection: 'items' | 'npcs' | 'events' | 'constants';
  draftReq: { key: string; nodes: string[]; n: number } | null;
  autosave: boolean;
  zoom: number;
  addMenu: { x: number; y: number; n: number } | null; // screen position of the add-node menu
}

const emptyRegistry: Registry = { items: {}, npcs: {}, events: {}, constants: {} };

let state: State = {
  ready: false,
  graphs: {},
  registry: emptyRegistry,
  loc: {},
  lang: 'en',
  openKey: null,
  graph: null,
  undo: [],
  redo: [],
  dirty: false,
  selected: [],
  conflicts: [],
  focus: null,
  sim: [],
  toast: null,
  panel: 'problems',
  registrySection: 'items',
  draftReq: null,
  autosave: false,
  zoom: 1,
  addMenu: null,
};

const listeners = new Set<() => void>();

export function getState() {
  return state;
}

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const l of listeners) l();
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function useEditor<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const keyOf = (g: Pick<Graph, 'kind' | 'id'>) => `${g.kind}:${g.id}`;

let toastN = 0;
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  setState({ toast: { text, kind, n: ++toastN } });
}

// --- Loading -------------------------------------------------------------------------------------------------------

export async function boot() {
  try {
    const { graphs, registry, localisation } = await api.all();
    const map: Record<string, Graph> = {};
    for (const g of graphs) map[keyOf(g)] = g;
    const want = new URLSearchParams(location.search).get('graph') ?? localStorageGet('graph');
    setState({ ready: true, graphs: map, registry, loc: localisation });
    open(want && map[want] ? want : (Object.keys(map).find((k) => k.startsWith('dialogue:')) ?? Object.keys(map)[0] ?? null));
  } catch (e) {
    setState({ ready: true, error: e instanceof Error ? e.message : String(e) });
  }
}

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(`graph-editor.${k}`);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(`graph-editor.${k}`, v);
  } catch {
    // private mode: not remembering the last graph is fine
  }
}

export function open(key: string | null, node?: string) {
  const s = state;
  if (key && s.openKey === key) {
    if (node) focusNode(key, node);
    return;
  }
  if (s.dirty && s.graph && s.openKey) {
    // Leaving with unsaved edits: keep them by saving (the alternative, silently dropping them, loses work)
    void save();
  }
  const g = key ? s.graphs[key] : null;
  setState({ openKey: key, graph: g ? structuredClone(g) : null, undo: [], redo: [], dirty: false, selected: node ? [node] : [], conflicts: [] });
  if (key) {
    localStorageSet('graph', key);
    history.replaceState(null, '', `?graph=${encodeURIComponent(key)}`);
  }
  if (key && node) focusNode(key, node);
}

let focusN = 0;
export function focusNode(key: string, node: string) {
  if (state.openKey !== key) open(key);
  setState({ focus: { key, node, n: ++focusN }, selected: [node] });
}

// --- Editing -------------------------------------------------------------------------------------------------------

let lastTag = '';
let lastTime = 0;

// Change the working copy. Edits with the same tag in quick succession (typing in one field) are one undo step.
export function edit(fn: (g: Graph) => void, tag = '') {
  const s = state;
  if (!s.graph) return;
  const next = structuredClone(s.graph);
  fn(next);
  if (same(next, s.graph)) return;
  const now = performance.now();
  const coalesce = tag && tag === lastTag && now - lastTime < 1200;
  lastTag = tag;
  lastTime = now;
  const base = s.openKey ? s.graphs[s.openKey] : null;
  setState({
    graph: next,
    undo: coalesce ? s.undo : [...s.undo.slice(-199), s.graph],
    redo: [],
    dirty: !same(next, base),
  });
  scheduleAutosave();
}

export function undo() {
  const s = state;
  if (!s.undo.length || !s.graph) return;
  const prev = s.undo[s.undo.length - 1];
  lastTag = '';
  setState({ graph: prev, undo: s.undo.slice(0, -1), redo: [...s.redo, s.graph], dirty: !same(prev, s.openKey ? s.graphs[s.openKey] : null) });
}

export function redo() {
  const s = state;
  if (!s.redo.length || !s.graph) return;
  const next = s.redo[s.redo.length - 1];
  lastTag = '';
  setState({ graph: next, redo: s.redo.slice(0, -1), undo: [...s.undo, s.graph], dirty: !same(next, s.openKey ? s.graphs[s.openKey] : null) });
}

let autosaveTimer = 0;
function scheduleAutosave() {
  if (!state.autosave) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => void save(), 1500);
}

export async function save() {
  const s = state;
  if (!s.graph || !s.openKey) return;
  const g = s.graph;
  const key = s.openKey;
  try {
    await api.save(g);
    setState((cur) => ({
      graphs: { ...cur.graphs, [key]: g },
      dirty: cur.openKey === key ? !same(cur.graph, g) : cur.dirty,
    }));
  } catch (e) {
    toast(`Save failed: ${e instanceof Error ? e.message : e}`, 'error');
  }
}

export async function revert() {
  const s = state;
  if (!s.openKey) return;
  const g = await api.graph(s.openKey);
  setState({ graphs: { ...s.graphs, [s.openKey]: g }, graph: structuredClone(g), undo: s.graph ? [...s.undo, s.graph] : s.undo, dirty: false, conflicts: [] });
}

export async function createGraph(kind: GraphKind, id: string, title?: string) {
  try {
    const g = await api.create(kind, id, title);
    setState((s) => ({ graphs: { ...s.graphs, [keyOf(g)]: g } }));
    open(keyOf(g));
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

export async function deleteGraph(key: string) {
  await api.remove(key);
  const graphs = { ...state.graphs };
  delete graphs[key];
  setState({ graphs });
  if (state.openKey === key) {
    setState({ dirty: false });
    open(Object.keys(graphs)[0] ?? null);
  }
}

export async function renameGraph(key: string, id: string) {
  if (state.dirty) await save();
  try {
    const g = await api.rename(key, id);
    const graphs = { ...state.graphs };
    delete graphs[key];
    graphs[keyOf(g)] = g;
    setState({ graphs, openKey: null, dirty: false });
    open(keyOf(g));
    setState({ loc: await api.localisation() });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error');
  }
}

// --- Localisation --------------------------------------------------------------------------------------------------

export function textOf(key: string, lang: string = state.lang): string | undefined {
  let cur: unknown = state.loc[lang];
  for (const p of key.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return typeof cur === 'string' ? cur : undefined;
}

export async function writeText(key: string, value: string, lang: string = state.lang) {
  if (textOf(key, lang) === value) return;
  // Optimistic: update the local tree, then persist
  const loc = structuredClone(state.loc);
  let cur = (loc[lang] ??= {}) as Record<string, unknown>;
  const parts = key.split('.');
  for (const p of parts.slice(0, -1)) {
    if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
  setState({ loc });
  try {
    await api.text(lang, key, value);
  } catch (e) {
    toast(`Couldn't write ${key}: ${e instanceof Error ? e.message : e}`, 'error');
  }
}

// --- Registry ------------------------------------------------------------------------------------------------------

export async function saveRegistry(r: Registry) {
  await api.saveRegistry(r);
  setState({ registry: r });
  toast('Registry saved');
}

// --- External changes ----------------------------------------------------------------------------------------------

export async function externalChange(key: string, deleted: boolean) {
  if (key === 'localisation') return setState({ loc: await api.localisation() });
  if (key === 'registry') return setState({ registry: await api.registry() });
  const s = state;
  if (deleted) {
    const graphs = { ...s.graphs };
    delete graphs[key];
    setState({ graphs });
    if (s.openKey === key) toast(`${key} was deleted on disk; saving will recreate it`, 'error');
    return;
  }
  let theirs: Graph;
  try {
    theirs = await api.graph(key);
  } catch {
    return; // half-written file, the next change event brings the full one
  }
  const cur = state;
  const base = cur.graphs[key];
  if (base && same(base, theirs)) return;
  if (cur.openKey !== key || !cur.graph) {
    setState({ graphs: { ...cur.graphs, [key]: theirs } });
    return;
  }
  if (!cur.dirty) {
    setState({ graphs: { ...cur.graphs, [key]: theirs }, graph: structuredClone(theirs), undo: [...cur.undo, cur.graph] });
    toast(`Reloaded ${key} from disk`);
    return;
  }
  const { merged, conflicts } = merge3(base ?? theirs, cur.graph, theirs);
  setState({
    graphs: { ...cur.graphs, [key]: theirs },
    graph: merged,
    undo: [...cur.undo, cur.graph],
    dirty: !same(merged, theirs),
    conflicts: [...cur.conflicts.filter((c) => !conflicts.some((x) => x.node === c.node && x.field === c.field)), ...conflicts],
  });
  toast(conflicts.length ? `Merged disk changes; ${conflicts.length} conflict(s) to resolve` : `Merged disk changes into your unsaved edits`);
}

export function resolveConflict(i: number, theirs: boolean) {
  const s = state;
  const c = s.conflicts[i];
  if (!c || !s.graph) return;
  if (theirs) edit((g) => Object.assign(g, takeTheirs(g, c)));
  setState((cur) => ({ conflicts: cur.conflicts.filter((_, j) => j !== i) }));
}
