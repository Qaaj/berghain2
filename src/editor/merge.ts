import type { Graph, GraphEdge, GraphNode } from '../graph/types';

// Node-level three-way merge for when a graph changes on disk while the editor holds unsaved edits.
// base = what the editor last loaded or saved, theirs = disk now, mine = in memory. Changes that only one side made are
// taken; a node field (pos, type, one param) changed differently on both sides is a conflict, resolved to mine until
// the user picks.

export interface Conflict {
  node: string; // '' for graph-level fields
  field: string; // 'pos' | 'type' | 'params.<name>' | 'node' (added/removed) | 'title' | 'notes' | 'meta'
  mine: unknown;
  theirs: unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function pick<T>(b: T, m: T, t: T, onConflict: () => void): T {
  if (same(m, t)) return m;
  if (same(m, b)) return t;
  if (same(t, b)) return m;
  onConflict();
  return m;
}

const edgeKey = (e: GraphEdge) => `${e.from.join('.')}>${e.to.join('.')}`;

export function merge3(base: Graph, mine: Graph, theirs: Graph): { merged: Graph; conflicts: Conflict[] } {
  const conflicts: Conflict[] = [];
  const merged: Graph = { ...mine, nodes: [], edges: [] };

  for (const f of ['title', 'notes', 'meta'] as const) {
    const v = pick(base[f], mine[f], theirs[f], () => conflicts.push({ node: '', field: f, mine: mine[f], theirs: theirs[f] }));
    if (v === undefined) delete merged[f];
    else (merged as unknown as Record<string, unknown>)[f] = v;
  }

  const B = new Map(base.nodes.map((n) => [n.id, n]));
  const M = new Map(mine.nodes.map((n) => [n.id, n]));
  const T = new Map(theirs.nodes.map((n) => [n.id, n]));
  // Keep mine's order, then nodes only theirs has
  const order = [...mine.nodes.map((n) => n.id), ...theirs.nodes.map((n) => n.id).filter((id) => !M.has(id))];

  for (const id of order) {
    const b = B.get(id);
    const m = M.get(id);
    const t = T.get(id);
    if (!m || !t) {
      // Added or removed on one side
      const v = pick(b, m, t, () => conflicts.push({ node: id, field: 'node', mine: m, theirs: t }));
      if (v) merged.nodes.push(v);
      continue;
    }
    const n: GraphNode = { id, type: m.type, pos: m.pos, params: {} };
    n.pos = pick(b?.pos, m.pos, t.pos, () => conflicts.push({ node: id, field: 'pos', mine: m.pos, theirs: t.pos })) as GraphNode['pos'];
    n.type = pick(b?.type, m.type, t.type, () => conflicts.push({ node: id, field: 'type', mine: m.type, theirs: t.type })) as string;
    const names = new Set([...Object.keys(m.params), ...Object.keys(t.params)]);
    for (const p of names) {
      const v = pick(b?.params[p], m.params[p], t.params[p], () =>
        conflicts.push({ node: id, field: `params.${p}`, mine: m.params[p], theirs: t.params[p] }),
      );
      if (v !== undefined) n.params[p] = v;
    }
    merged.nodes.push(n);
  }

  const be = new Set(base.edges.map(edgeKey));
  const me = new Set(mine.edges.map(edgeKey));
  const te = new Set(theirs.edges.map(edgeKey));
  const ids = new Set(merged.nodes.map((n) => n.id));
  const all = [...mine.edges, ...theirs.edges.filter((e) => !me.has(edgeKey(e)))];
  merged.edges = all.filter((e) => {
    const k = edgeKey(e);
    const keep = be.has(k) ? me.has(k) && te.has(k) : me.has(k) || te.has(k);
    return keep && ids.has(e.from[0]) && ids.has(e.to[0]);
  });
  return { merged, conflicts };
}

// Apply theirs for one conflict
export function takeTheirs(g: Graph, c: Conflict): Graph {
  const out: Graph = structuredClone(g);
  if (!c.node) {
    (out as unknown as Record<string, unknown>)[c.field] = c.theirs;
    if (c.theirs === undefined) delete (out as unknown as Record<string, unknown>)[c.field];
    return out;
  }
  const i = out.nodes.findIndex((n) => n.id === c.node);
  if (c.field === 'node') {
    if (c.theirs === undefined) {
      out.nodes.splice(i, 1);
      out.edges = out.edges.filter((e) => e.from[0] !== c.node && e.to[0] !== c.node);
    } else if (i >= 0) out.nodes[i] = structuredClone(c.theirs as GraphNode);
    else out.nodes.push(structuredClone(c.theirs as GraphNode));
    return out;
  }
  const n = out.nodes[i];
  if (!n) return out;
  if (c.field === 'pos') n.pos = c.theirs as GraphNode['pos'];
  else if (c.field === 'type') n.type = c.theirs as string;
  else {
    const p = c.field.slice('params.'.length);
    if (c.theirs === undefined) delete n.params[p];
    else n.params[p] = structuredClone(c.theirs);
  }
  return out;
}
