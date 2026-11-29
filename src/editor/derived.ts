import { createContext, useContext, useMemo } from 'react';
import { checkCondition, checkEffects, checkNumber, type ArgKind, type CheckContext } from '../graph/expr';
import { nodeDef, type ParamDef } from '../graph/nodes';
import type { Graph, Registry } from '../graph/types';
import { familyOf } from '../graph/types';
import { checkContext, validate, type Problem } from '../graph/validate';
import { useEditor } from './store';

// Everything computed from all graphs at once: the check context for live field checking, the Problems list, and a
// usage index (who sets / reads / emits / waits on an id) for the Refs panel and autocomplete.

export type UseKind = ArgKind; // item, flag, mission, step, event, const, key, size
export interface Use {
  key: string; // graph key
  node: string;
  field: string;
  fn: string; // the function, or 'on' for an exit's event
  kind: UseKind;
  id: string;
  mission?: string;
  write: boolean; // sets / emits / starts / gives, as opposed to reads / waits
}

const WRITES = new Set(['set', 'unset', 'emit', 'start', 'give', 'take']);

export interface Derived {
  graphs: Graph[]; // disk versions with the open graph's working copy swapped in
  ctx: CheckContext;
  problems: Problem[];
  uses: Use[];
  byId: Map<string, Use[]>; // `${kind}:${id}` -> uses
  vocab: Record<'item' | 'flag' | 'mission' | 'event' | 'const' | 'key' | 'here', string[]>;
  steps: Record<string, string[]>;
}

// Walk every expression-ish param of a node, generically from its type definition
export function forEachExpr(
  node: Graph['nodes'][number],
  visit: (src: string, type: ParamDef['type'], field: string) => void,
) {
  const def = nodeDef(node.type);
  if (!def) return;
  const walk = (defs: ParamDef[], obj: Record<string, unknown>, prefix: string) => {
    for (const p of defs) {
      const v = obj[p.name];
      if (p.type === 'list' && Array.isArray(v)) {
        v.forEach((row, i) => walk(p.fields ?? [], (row ?? {}) as Record<string, unknown>, `${prefix}${p.name}[${i}].`));
      } else if (typeof v === 'string' && v.trim() && ['condition', 'number-expr', 'effects', 'event'].includes(p.type)) {
        visit(v, p.type, prefix + p.name);
      }
    }
  };
  walk(def.params, node.params, '');
}

export function computeDerived(graphs: Graph[], registry: Registry, en: Record<string, unknown> | undefined): Derived {
  const ctx = checkContext(graphs, registry);
  const { problems } = validate({ graphs, registry, localisation: en });
  const uses: Use[] = [];
  for (const g of graphs) {
    if (familyOf(g.kind) !== 'flow') continue;
    const key = `${g.kind}:${g.id}`;
    for (const n of g.nodes) {
      forEachExpr(n, (src, type, field) => {
        if (type === 'event') {
          uses.push({ key, node: n.id, field, fn: 'on', kind: 'event', id: src.trim(), write: false });
          return;
        }
        const r = type === 'condition' ? checkCondition(src, ctx) : type === 'number-expr' ? checkNumber(src, ctx) : checkEffects(src, ctx);
        for (const ref of r.refs) uses.push({ key, node: n.id, field, fn: ref.fn, kind: ref.kind, id: ref.id, mission: ref.mission, write: WRITES.has(ref.fn) });
      });
    }
  }
  const byId = new Map<string, Use[]>();
  for (const u of uses) {
    const k = `${u.kind}:${u.id}`;
    byId.set(k, [...(byId.get(k) ?? []), u]);
  }
  const ids = (kind: UseKind) => [...new Set(uses.filter((u) => u.kind === kind).map((u) => u.id))];
  const vocab = {
    item: Object.keys(registry.items),
    const: Object.keys(registry.constants),
    mission: Object.keys(ctx.missions),
    event: [...new Set([...Object.keys(registry.events), ...ids('event')])].sort(),
    flag: ids('flag').sort(),
    key: ids('key').sort(),
    here: [...new Set(graphs.flatMap((g) => (g.kind === 'place' && Array.isArray(g.meta?.here) ? (g.meta.here as string[]) : [])))].sort(),
  };
  return { graphs, ctx, problems, uses, byId, vocab, steps: ctx.missions };
}

export const DerivedContext = createContext<Derived | null>(null);

export function useComputeDerived(): Derived {
  const graphs = useEditor((s) => s.graphs);
  const graph = useEditor((s) => s.graph);
  const openKey = useEditor((s) => s.openKey);
  const registry = useEditor((s) => s.registry);
  const loc = useEditor((s) => s.loc);
  return useMemo(() => {
    const list = Object.entries(graphs).map(([k, g]) => (k === openKey && graph ? graph : g));
    if (openKey && graph && !graphs[openKey]) list.push(graph);
    return computeDerived(list, registry, loc.en as Record<string, unknown> | undefined);
  }, [graphs, graph, openKey, registry, loc]);
}

export function useDerived(): Derived {
  const d = useContext(DerivedContext);
  if (!d) throw new Error('useDerived outside DerivedContext');
  return d;
}
