import { inputsOf, nodeDef, outputsOf, type NodeTypeDef } from './nodes';
import type { Graph, GraphKind, GraphNode, SocketRef } from './types';
import { familyOf } from './types';
import { sayKey } from './places';

// Graph edits as pure functions over a Graph, with the same rules as the editor's canvas: one edge per flow output,
// one per single (non-multi) pipeline input, sockets must exist and their types match. tools/graph/ops.ts wraps them
// with file IO for the CLI and the MCP server; the editor can move onto them later.

export const ID = /^[a-z0-9_]+$/;

// The starters the editor uses for a new graph
export function blankGraph(kind: GraphKind, id: string, title?: string): Graph {
  const g: Graph = { version: 1, id, kind, title: title || id, nodes: [], edges: [] };
  if (kind === 'dialogue') {
    g.nodes.push({ id: 'start', type: 'dialogue.start', pos: [0, 0], params: { branches: [] } });
    g.nodes.push({ id: 'hello', type: 'dialogue.line', pos: [340, 0], params: { choices: [] } });
    g.edges.push({ from: ['start', 'else'], to: ['hello', 'in'] });
  } else if (kind === 'place') {
    g.nodes.push({ id: 'enter', type: 'place.enter', pos: [0, 0], params: { branches: [] } });
  } else if (kind !== 'pipeline') {
    g.nodes.push({ id: 'start', type: 'machine.start', pos: [0, 0], params: {} });
  }
  return g;
}

export function uniqueId(g: Graph, base: string) {
  const taken = new Set(g.nodes.map((n) => n.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

export function defaultParams(def: NodeTypeDef): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const p of def.params) {
    if (p.type === 'list') params[p.name] = [];
    else if (p.default !== undefined) params[p.name] = p.default;
  }
  return params;
}

const findNode = (g: Graph, id: string) => {
  const n = g.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`${g.kind}:${g.id} has no node '${id}' (nodes: ${g.nodes.map((x) => x.id).join(', ')})`);
  return n;
};

export interface AddNode {
  type: string;
  id?: string;
  pos?: [number, number];
  params?: Record<string, unknown>;
}

export function addNode(g: Graph, a: AddNode): GraphNode {
  const def = nodeDef(a.type);
  if (!def) throw new Error(`unknown node type '${a.type}' (see node-types)`);
  if (!def.kinds.includes(g.kind)) throw new Error(`'${a.type}' doesn't belong in a ${g.kind} graph (it's for ${def.kinds.join(', ')})`);
  const id = a.id ?? uniqueId(g, def.type.split('.').pop()!.replace(/[^a-z0-9_]/g, '_'));
  if (!ID.test(id)) throw new Error(`node id '${id}' must be lowercase letters, digits and _`);
  if (g.nodes.some((n) => n.id === id)) throw new Error(`${g.kind}:${g.id} already has a node '${id}'`);
  // Default placement: right of everything, so a new node never lands on top of another
  const pos = a.pos ?? [g.nodes.length ? Math.max(...g.nodes.map((n) => n.pos[0])) + 340 : 0, 0];
  const node: GraphNode = { id, type: def.type, pos, params: { ...defaultParams(def), ...(a.params ?? {}) } };
  g.nodes.push(node);
  return node;
}

export interface UpdateNode {
  id?: string; // rename (edges follow)
  type?: string;
  pos?: [number, number];
  params?: Record<string, unknown>; // merged into the existing params; a null value removes that param
}

export function updateNode(g: Graph, nodeId: string, u: UpdateNode): GraphNode {
  const n = findNode(g, nodeId);
  if (u.type !== undefined) {
    const def = nodeDef(u.type);
    if (!def) throw new Error(`unknown node type '${u.type}'`);
    if (!def.kinds.includes(g.kind)) throw new Error(`'${u.type}' doesn't belong in a ${g.kind} graph`);
    n.type = u.type;
  }
  if (u.pos) n.pos = u.pos;
  if (u.params) {
    for (const [k, v] of Object.entries(u.params)) {
      if (v === null) delete n.params[k];
      else n.params[k] = v;
    }
  }
  if (u.id !== undefined && u.id !== nodeId) {
    if (!ID.test(u.id)) throw new Error(`node id '${u.id}' must be lowercase letters, digits and _`);
    if (g.nodes.some((x) => x.id === u.id)) throw new Error(`${g.kind}:${g.id} already has a node '${u.id}'`);
    n.id = u.id;
    for (const e of g.edges) {
      if (e.from[0] === nodeId) e.from[0] = u.id;
      if (e.to[0] === nodeId) e.to[0] = u.id;
    }
    if (g.meta?.broke === nodeId) g.meta.broke = u.id;
  }
  return n;
}

export function removeNode(g: Graph, nodeId: string): { edges: number } {
  findNode(g, nodeId);
  const before = g.edges.length;
  g.nodes = g.nodes.filter((n) => n.id !== nodeId);
  g.edges = g.edges.filter((e) => e.from[0] !== nodeId && e.to[0] !== nodeId);
  return { edges: before - g.edges.length };
}

// "node.socket" or just "node" (when the node has exactly one socket on that side)
export function parseSocketRef(g: Graph, ref: string, side: 'out' | 'in'): SocketRef {
  const dot = ref.indexOf('.');
  const nodeId = dot < 0 ? ref : ref.slice(0, dot);
  const n = findNode(g, nodeId);
  if (dot >= 0) return [nodeId, ref.slice(dot + 1)];
  const sockets = side === 'out' ? outputsOf(n) : inputsOf(n);
  if (sockets.length !== 1) {
    throw new Error(`'${nodeId}' has ${sockets.length} ${side === 'out' ? 'outputs' : 'inputs'}, say which: ${sockets.map((s) => `${nodeId}.${s.name}`).join(', ') || '(none)'}`);
  }
  return [nodeId, sockets[0].name];
}

export function connect(g: Graph, from: SocketRef, to: SocketRef): { replaced: number } {
  const a = findNode(g, from[0]);
  const b = findNode(g, to[0]);
  const out = outputsOf(a).find((s) => s.name === from[1]);
  const inp = inputsOf(b).find((s) => s.name === to[1]);
  if (!out) throw new Error(`'${a.id}' has no output '${from[1]}' (outputs: ${outputsOf(a).map((s) => s.name).join(', ') || 'none'})`);
  if (!inp) throw new Error(`'${b.id}' has no input '${to[1]}' (inputs: ${inputsOf(b).map((s) => s.name).join(', ') || 'none'})`);
  if (out.type !== inp.type && out.type !== 'any' && inp.type !== 'any') throw new Error(`can't connect ${out.type} to ${inp.type}`);
  const before = g.edges.length;
  // A flow output leads to one place; a single input takes one edge
  if (familyOf(g.kind) === 'flow') g.edges = g.edges.filter((e) => !(e.from[0] === from[0] && e.from[1] === from[1]));
  if (!inp.multi && inp.type !== 'flow') g.edges = g.edges.filter((e) => !(e.to[0] === to[0] && e.to[1] === to[1]));
  const replaced = before - g.edges.length;
  g.edges.push({ from, to });
  return { replaced };
}

// Removes the edges from `from`, narrowed to those going to `to` when given
export function disconnect(g: Graph, from: SocketRef, to?: SocketRef): { removed: number } {
  const before = g.edges.length;
  g.edges = g.edges.filter(
    (e) => !(e.from[0] === from[0] && e.from[1] === from[1] && (!to || (e.to[0] === to[0] && e.to[1] === to[1]))),
  );
  const removed = before - g.edges.length;
  if (!removed) throw new Error(`no edge from ${from.join('.')}${to ? ` to ${to.join('.')}` : ''}`);
  return { removed };
}

// --- Dotted paths: "choices[2].when", "choices[sure].do" (a list row by its id), "meta.broke" ----------------------

type Seg = string | number | { id: string };

function parsePath(path: string): Seg[] {
  const out: Seg[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[([^\]]*)\]/g)) {
    if (m[1] !== undefined) out.push(m[1]);
    else out.push(/^\d+$/.test(m[2]) ? Number(m[2]) : { id: m[2] });
  }
  if (!out.length) throw new Error(`empty path`);
  return out;
}

function step(cur: unknown, seg: Seg, path: string, create: boolean, next?: Seg): unknown {
  if (typeof seg === 'object') {
    if (!Array.isArray(cur)) throw new Error(`${path}: [${seg.id}] needs a list`);
    const row = cur.find((r) => (r as { id?: string })?.id === seg.id);
    if (row !== undefined || !create) return row;
    const fresh = { id: seg.id };
    cur.push(fresh);
    return fresh;
  }
  if (cur === null || typeof cur !== 'object') return undefined;
  const o = cur as Record<string | number, unknown>;
  if (o[seg] === undefined && create) o[seg] = typeof next === 'number' || typeof next === 'object' ? [] : {};
  return o[seg];
}

export function getPath(obj: unknown, path: string): unknown {
  let cur = obj;
  for (const seg of parsePath(path)) {
    cur = step(cur, seg, path, false);
    if (cur === undefined) return undefined;
  }
  return cur;
}

// Sets a value, creating missing objects and list rows (a [id] row that doesn't exist is appended). undefined or null
// removes the key (or the list row, for a path ending in [i] / [id]).
export function setPath(obj: object, path: string, value: unknown) {
  const segs = parsePath(path);
  let cur: unknown = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    cur = step(cur, segs[i], path, true, segs[i + 1]);
    if (cur === null || typeof cur !== 'object') throw new Error(`${path}: can't go into ${JSON.stringify(cur)}`);
  }
  const last = segs[segs.length - 1];
  const remove = value === undefined || value === null;
  if (Array.isArray(cur)) {
    const i = typeof last === 'object' ? cur.findIndex((r) => (r as { id?: string })?.id === last.id) : typeof last === 'number' ? last : -1;
    if (typeof last === 'string') throw new Error(`${path}: '${last}' on a list, use [index] or [id]`);
    if (remove) {
      if (i >= 0 && i < cur.length) cur.splice(i, 1);
    } else if (i >= 0) cur[i] = value;
    else cur.push(value);
    return;
  }
  if (typeof last !== 'string' && typeof last !== 'number') throw new Error(`${path}: [${last.id}] needs a list`);
  const o = cur as Record<string | number, unknown>;
  if (remove) delete o[last];
  else o[last] = value;
}

// --- Human summary -------------------------------------------------------------------------------------------------

const PARAM_SKIP = new Set(['choices', 'branches', 'exits', 'spots', 'vars', 'else']);

export function summarize(g: Graph, text?: (key: string) => string | undefined): string {
  const lines: string[] = [`${g.kind}:${g.id}  "${g.title ?? g.id}"  (${g.nodes.length} nodes, ${g.edges.length} edges)`];
  if (g.notes) lines.push(`notes: ${g.notes}`);
  if (g.meta && Object.keys(g.meta).length) lines.push(`meta: ${JSON.stringify(g.meta)}`);
  const target = (node: string, socket: string) =>
    g.edges.filter((e) => e.from[0] === node && e.from[1] === socket).map((e) => (e.to[1] === 'in' ? e.to[0] : e.to.join('.')));
  const arrow = (node: string, socket: string) => {
    const t = target(node, socket);
    return t.length ? ` → ${t.join(', ')}` : familyOf(g.kind) === 'flow' ? ' → (end)' : '';
  };
  const textKey = (node: string, sub: string) =>
    g.kind === 'dialogue' ? `talk.${g.id}.${node}.${sub}` : g.kind === 'mission' || g.kind === 'story' ? `missions.${g.id}.${node}` : g.kind === 'place' ? `place.${g.id}.${node}` : '';
  const quote = (k: string) => {
    const v = k && text?.(k);
    return typeof v === 'string' ? `  “${v.length > 70 ? v.slice(0, 67) + '…' : v}”` : '';
  };
  for (const n of g.nodes) {
    lines.push('');
    const head =
      n.type === 'dialogue.line' ? quote(textKey(n.id, 'line')) : n.type === 'place.say' ? quote(sayKey(g.id, n)) : n.type === 'machine.step' ? quote(textKey(n.id, '')) : '';
    lines.push(`[${n.id}] ${n.type}${head}`);
    const p = n.params as Record<string, unknown>;
    for (const [k, v] of Object.entries(p)) {
      if (PARAM_SKIP.has(k) || v === '' || v === undefined) continue;
      lines.push(`    ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
    }
    const rows = (k: string) => (p[k] as Record<string, string>[] | undefined) ?? [];
    for (const b of rows('branches')) lines.push(`    branch ${b.id}${b.when ? ` when ${b.when}` : ''}${b.do ? `; do ${b.do}` : ''}${arrow(n.id, `branch:${b.id}`)}`);
    for (const b of rows('vars')) lines.push(`    var ${b.id} = ${b.value ?? ''}`);
    for (const sp of rows('spots') as unknown as Record<string, unknown>[]) {
      const bits = [sp.item && `item ${sp.item}`, sp.when && `when ${sp.when}`, sp.do && `do ${sp.do}`].filter(Boolean).join('; ');
      lines.push(`    spot ${sp.id} (${sp.x},${sp.y} ${sp.w}x${sp.h})${bits ? ` ${bits}` : ''}${quote(`place.${g.id}.${n.id}.${sp.id}.look`)}`);
    }
    if (n.type === 'dialogue.start') lines.push(`    else${arrow(n.id, 'else')}`);
    if (n.type === 'place.enter' || n.type === 'place.interact') lines.push(`    else${p.else ? ` (do ${p.else})` : ''}${arrow(n.id, 'else')}`);
    if (n.type === 'place.say') lines.push(`    then${arrow(n.id, 'then')}`);
    for (const c of rows('choices')) {
      const bits = [c.when && `when ${c.when}`, c.price && `price ${c.price}`, c.do && `do ${c.do}`].filter(Boolean).join('; ');
      lines.push(`    choice ${c.id}${bits ? ` (${bits})` : ''}${arrow(n.id, `choice:${c.id}`)}${quote(textKey(n.id, c.id))}`);
    }
    for (const x of rows('exits')) {
      const bits = [x.on && `on ${x.on}`, x.when && `when ${x.when}`, x.do && `do ${x.do}`].filter(Boolean).join('; ');
      lines.push(`    exit ${x.id}${bits ? ` (${bits})` : ''}${arrow(n.id, `exit:${x.id}`)}`);
    }
    if (familyOf(g.kind) === 'pipeline' || n.type === 'machine.start') {
      for (const s of outputsOf(n)) {
        const t = target(n.id, s.name);
        if (t.length) lines.push(`    ${s.name} → ${t.join(', ')}`);
      }
    }
  }
  return lines.join('\n');
}
