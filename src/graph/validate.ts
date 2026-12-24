import { checkCondition, checkEffects, checkNumber, type CheckContext, type Ref } from './expr';
import { inputsOf, nodeDef, outputsOf } from './nodes';
import { inspectKey, placeholders, sayKey, SHARED_TEXT, stepKey } from './places';
import type { DialogueBranch, DialogueChoice, Graph, MachineExit, PlaceBranch, PlaceInspectParams, PlaceInteractParams, PlaceSayParams, PlaceTalkParams, Registry } from './types';
import { familyOf } from './types';

// Checks graphs one by one (structure, sockets, expressions) and together (flags read but never set, events waited on
// but never emitted). Used by the editor (live, per field), `npm run graph -- validate`, `npm run build` and MCP.

export interface Problem {
  graph: string; // "<kind>:<id>"
  node?: string;
  field?: string; // e.g. "choices[2].when"
  message: string;
  severity: 'error' | 'warning';
}

export interface ValidateInput {
  graphs: Graph[];
  registry: Registry;
  localisation?: Record<string, unknown>; // the "en" tree; when given, missing text keys are warnings
  // Pipeline node types are checked by tools/graph (they need Node); hook for extra per-graph checks
  extra?: (g: Graph) => Problem[];
}

export interface RefIndex {
  // id -> where it is used, for "who sets/reads/emits/listens" in the editor
  flagsSet: Map<string, string[]>;
  flagsRead: Map<string, string[]>;
  eventsEmitted: Map<string, string[]>;
  eventsHeard: Map<string, string[]>;
  missionsStarted: Map<string, string[]>;
}

export function checkContext(graphs: Graph[], registry: Registry): CheckContext {
  const missions: Record<string, string[]> = {};
  for (const g of graphs) {
    if (g.kind === 'mission' || g.kind === 'story') missions[g.id] = g.nodes.map((n) => n.id);
  }
  return { registry, missions };
}

export function validate(input: ValidateInput): { problems: Problem[]; refs: RefIndex } {
  const { graphs, registry } = input;
  const ctx = checkContext(graphs, registry);
  const problems: Problem[] = [];
  const refs: RefIndex = {
    flagsSet: new Map(),
    flagsRead: new Map(),
    eventsEmitted: new Map(),
    eventsHeard: new Map(),
    missionsStarted: new Map(),
  };
  const note = (m: Map<string, string[]>, id: string, where: string) => m.set(id, [...(m.get(id) ?? []), where]);

  const ids = new Set<string>();
  for (const g of graphs) {
    const gid = `${g.kind}:${g.id}`;
    const p = (message: string, node?: string, field?: string, severity: 'error' | 'warning' = 'error') =>
      problems.push({ graph: gid, node, field, message, severity });
    if (ids.has(gid)) p(`duplicate graph id`);
    ids.add(gid);

    // Structure
    const nodeIds = new Set<string>();
    for (const n of g.nodes) {
      if (nodeIds.has(n.id)) p(`duplicate node id '${n.id}'`, n.id);
      nodeIds.add(n.id);
      const def = nodeDef(n.type);
      if (!def) p(`unknown node type '${n.type}'`, n.id);
      else if (!def.kinds.includes(g.kind)) p(`'${n.type}' doesn't belong in a ${g.kind} graph`, n.id);
    }
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const inCount = new Map<string, number>();
    for (const e of g.edges) {
      const from = byId.get(e.from[0]);
      const to = byId.get(e.to[0]);
      if (!from || !to) {
        p(`edge ${e.from.join('.')} -> ${e.to.join('.')} points at a missing node`);
        continue;
      }
      const out = outputsOf(from).find((s) => s.name === e.from[1]);
      const inp = inputsOf(to).find((s) => s.name === e.to[1]);
      if (!out) p(`no output socket '${e.from[1]}'`, from.id);
      if (!inp) p(`no input socket '${e.to[1]}'`, to.id);
      if (out && inp && out.type !== inp.type && out.type !== 'any' && inp.type !== 'any') {
        p(`can't connect ${out.type} to ${inp.type}`, to.id);
      }
      const key = `${e.to[0]}.${e.to[1]}`;
      inCount.set(key, (inCount.get(key) ?? 0) + 1);
      if (inp && !inp.multi && inCount.get(key)! > 1) p(`input '${e.to[1]}' has more than one edge`, to.id);
    }
    // An output socket leads to one place
    const outSeen = new Set<string>();
    for (const e of g.edges) {
      const key = e.from.join('.');
      if (familyOf(g.kind) === 'flow' && outSeen.has(key)) p(`'${e.from[1]}' has more than one edge`, e.from[0]);
      outSeen.add(key);
    }

    if (familyOf(g.kind) === 'flow') {
      // here() names what the place's scene passes in (meta.here); other graphs have no "here"
      const here = g.kind === 'place' && Array.isArray(g.meta?.here) ? (g.meta.here as string[]) : [];
      const gctx: CheckContext = { ...ctx, here };
      const expr = (src: unknown, want: 'condition' | 'number' | 'effects', node: string, field: string) => {
        if (typeof src !== 'string' || !src.trim()) return;
        const r = want === 'condition' ? checkCondition(src, gctx) : want === 'number' ? checkNumber(src, gctx) : checkEffects(src, gctx);
        for (const d of r.diags) p(`${d.message} (at ${d.at}: ${src})`, node, field, d.severity);
        for (const ref of r.refs) collect(ref, `${gid}/${node}`);
      };
      const collect = (ref: Ref, where: string) => {
        if (ref.kind === 'flag') note(ref.fn === 'flag' ? refs.flagsRead : refs.flagsSet, ref.id, where);
        if (ref.kind === 'event') note(refs.eventsEmitted, ref.id, where);
        if (ref.kind === 'mission' && ref.fn === 'start') note(refs.missionsStarted, ref.id, where);
        if (ref.kind === 'key' && input.localisation && lookup(input.localisation, ref.id) === undefined) {
          problems.push({ graph: gid, node: where.split('/')[1], message: `no text for '${ref.id}'`, severity: 'warning' });
        }
      };

      if (g.kind === 'dialogue') {
        const starts = g.nodes.filter((n) => n.type === 'dialogue.start');
        if (starts.length !== 1) p(`needs exactly one start node (has ${starts.length})`);
        const broke = g.meta?.broke as string | undefined;
        if (broke && !byId.has(broke)) p(`meta.broke points at missing node '${broke}'`);
        if (!(g.id in registry.npcs)) p(`'${g.id}' isn't an npc in the registry`, undefined, undefined, 'warning');
      } else if (g.kind === 'place') {
        const enters = g.nodes.filter((n) => n.type === 'place.enter');
        if (enters.length > 1) p(`has ${enters.length} enter nodes, a place starts one way`);
        if (g.meta?.here !== undefined && (!Array.isArray(g.meta.here) || g.meta.here.some((h) => typeof h !== 'string' || !/^[a-z0-9_]+$/.test(h)))) {
          p(`meta.here is a list of lowercase ids`);
        }
        const targets = new Map<string, string>();
        for (const n of g.nodes.filter((x) => x.type === 'place.interact')) {
          const t = (n.params as PlaceInteractParams).target;
          if (!t) p(`interact has no target`, n.id, 'target');
          else if (!/^[a-z0-9_]+(\.[a-z0-9_]+)?$/.test(t)) p(`target '${t}' is lowercase, like pfand, npc.cop or block.bin_black`, n.id, 'target');
          else if (targets.has(t)) p(`target '${t}' is already handled by '${targets.get(t)}'`, n.id, 'target');
          else targets.set(t, n.id);
        }
      } else {
        const starts = g.nodes.filter((n) => n.type === 'machine.start');
        if (starts.length !== 1) p(`needs exactly one start node (has ${starts.length})`);
        if (!g.nodes.some((n) => n.type === 'machine.end') && g.kind === 'mission') p(`has no end node`, undefined, undefined, 'warning');
      }

      for (const n of g.nodes) {
        const linked = new Set(g.edges.filter((e) => e.from[0] === n.id).map((e) => e.from[1]));
        if (n.type === 'dialogue.start') {
          const bs = (n.params.branches as DialogueBranch[] | undefined) ?? [];
          dupIds(bs, n.id, 'branches', p);
          bs.forEach((b, i) => {
            expr(b.when, 'condition', n.id, `branches[${i}].when`);
            if (!linked.has(`branch:${b.id}`)) p(`branch '${b.id}' leads nowhere`, n.id, `branches[${i}]`);
          });
          if (!linked.has('else')) p(`'else' leads nowhere`, n.id);
        }
        if (n.type === 'dialogue.line') {
          const cs = (n.params.choices as DialogueChoice[] | undefined) ?? [];
          dupIds(cs, n.id, 'choices', p);
          cs.forEach((c, i) => {
            expr(c.when, 'condition', n.id, `choices[${i}].when`);
            expr(c.price, 'number', n.id, `choices[${i}].price`);
            expr(c.do, 'effects', n.id, `choices[${i}].do`);
          });
          textKey(input, `talk.${g.id}.${n.id}.line`, gid, n.id, problems);
          cs.forEach((c) => textKey(input, `talk.${g.id}.${n.id}.${c.id}`, gid, n.id, problems));
        }
        if (n.type === 'machine.step') textKey(input, stepKey(g.id, n.id), gid, n.id, problems);
        if (n.type === 'place.talk') {
          const npc = (n.params as PlaceTalkParams).npc;
          if (!npc || !graphs.some((d) => d.kind === 'dialogue' && d.id === npc)) p(`no dialogue graph '${npc ?? ''}'`, n.id, 'npc');
        }
        if (n.type === 'machine.step' || n.type === 'machine.end') expr(n.params.enter, 'effects', n.id, 'enter');
        if (n.type === 'machine.step') {
          const xs = (n.params.exits as MachineExit[] | undefined) ?? [];
          dupIds(xs, n.id, 'exits', p);
          xs.forEach((x, i) => {
            expr(x.when, 'condition', n.id, `exits[${i}].when`);
            expr(x.do, 'effects', n.id, `exits[${i}].do`);
            if (x.on) note(refs.eventsHeard, x.on, `${gid}/${n.id}`);
            if (!linked.has(`exit:${x.id}`)) p(`exit '${x.id}' leads nowhere`, n.id, `exits[${i}]`);
          });
          if (!xs.length) p(`step has no exits, the ${g.kind} gets stuck here`, n.id, undefined, 'warning');
        }
        if (n.type === 'machine.start' && !linked.has('next')) p(`start leads nowhere`, n.id);
        if (n.type === 'place.enter' || n.type === 'place.interact') {
          const bs = (n.params.branches as PlaceBranch[] | undefined) ?? [];
          dupIds(bs, n.id, 'branches', p);
          bs.forEach((b, i) => {
            expr(b.when, 'condition', n.id, `branches[${i}].when`);
            expr(b.do, 'effects', n.id, `branches[${i}].do`);
            if (!b.do?.trim() && !linked.has(`branch:${b.id}`)) p(`branch '${b.id}' does nothing`, n.id, `branches[${i}]`, 'warning');
          });
          expr(n.params.else, 'effects', n.id, 'else');
          if (n.type === 'place.interact') {
            const prompt = (n.params as PlaceInteractParams).prompt;
            if (!prompt) p(`interact has no prompt (a text key like prompt.look)`, n.id, 'prompt', 'warning');
            else textKey(input, prompt, gid, n.id, problems);
          }
        }
        if (n.type === 'place.say') {
          const sp = n.params as PlaceSayParams;
          expr(sp.do, 'effects', n.id, 'do');
          const vars = sp.vars ?? [];
          dupIds(vars, n.id, 'vars', p);
          vars.forEach((v, i) => {
            if (!v.value?.trim()) p(`var '${v.id}' has no value`, n.id, `vars[${i}].value`);
            expr(v.value, 'number', n.id, `vars[${i}].value`);
          });
          if (sp.ms !== undefined && !(typeof sp.ms === 'number' && sp.ms > 0)) p(`ms is a positive number of milliseconds`, n.id, 'ms');
          const key = sayKey(g.id, n);
          if (sp.text !== undefined && sp.text.trim() && !sp.text.trim().startsWith(SHARED_TEXT)) p(`text is a shared key, place.shared.<line>`, n.id, 'text');
          textKey(input, key, gid, n.id, problems);
          const said = input.localisation && lookup(input.localisation, key);
          if (typeof said === 'string') {
            for (const name of placeholders(said)) {
              if (name !== 'money' && !vars.some((v) => v.id === name)) p(`the text uses {${name}} but the node has no var '${name}'`, n.id, 'vars', 'warning');
            }
          }
        }
        if (n.type === 'place.inspect') {
          const ip = n.params as PlaceInspectParams;
          if (!ip.art) p(`inspect has no art (texture inspect_<art>)`, n.id, 'art');
          const spots = ip.spots ?? [];
          dupIds(spots, n.id, 'spots', p);
          for (const sub of ['title', 'intro']) textKey(input, inspectKey(g.id, n.id, sub), gid, n.id, problems);
          spots.forEach((s, i) => {
            for (const k of ['x', 'y', 'w', 'h'] as const) {
              if (typeof s[k] !== 'number' || s[k] < 0) p(`spot '${s.id}' needs ${k} (native pixels)`, n.id, `spots[${i}].${k}`);
            }
            if (s.item && !(s.item in registry.items)) p(`unknown item '${s.item}'`, n.id, `spots[${i}].item`);
            expr(s.when, 'condition', n.id, `spots[${i}].when`);
            expr(s.do, 'effects', n.id, `spots[${i}].do`);
            textKey(input, inspectKey(g.id, n.id, `${s.id}.look`), gid, n.id, problems);
            if (s.item) textKey(input, inspectKey(g.id, n.id, `${s.id}.take`), gid, n.id, problems);
          });
          if (!spots.length) p(`inspect has no spots`, n.id, 'spots', 'warning');
        }
      }

      // Reachability: everything but the start should have an incoming edge
      const reached = new Set(g.edges.map((e) => e.to[0]));
      for (const n of g.nodes) {
        const root = n.type.endsWith('.start') || n.type === 'place.enter' || n.type === 'place.interact';
        if (!root && !reached.has(n.id) && n.id !== g.meta?.broke) {
          p(`nothing leads here`, n.id, undefined, 'warning');
        }
      }
    }

    if (input.extra) problems.push(...input.extra(g));
  }

  // Cross-graph
  for (const [flag, where] of refs.flagsRead) {
    if (!refs.flagsSet.has(flag)) problems.push({ graph: where[0].split('/')[0], node: where[0].split('/')[1], message: `flag '${flag}' is read but never set`, severity: 'warning' });
  }
  for (const [event, where] of refs.eventsHeard) {
    if (!refs.eventsEmitted.has(event) && (registry.events[event]?.game ?? 'hears') !== 'emits') {
      problems.push({ graph: where[0].split('/')[0], node: where[0].split('/')[1], message: `event '${event}' is waited on but nothing emits it`, severity: 'error' });
    }
  }
  for (const [event, where] of refs.eventsEmitted) {
    if (!refs.eventsHeard.has(event) && registry.events[event]?.game !== 'hears') problems.push({ graph: where[0].split('/')[0], node: where[0].split('/')[1], message: `event '${event}' is emitted but nothing waits on it`, severity: 'warning' });
  }
  for (const g of graphs) {
    if (g.kind === 'mission' && !g.meta?.autostart && !refs.missionsStarted.has(g.id)) {
      problems.push({ graph: `mission:${g.id}`, message: `nothing starts this mission`, severity: 'warning' });
    }
  }
  return { problems, refs };
}

function dupIds(list: { id: string }[], node: string, field: string, p: (m: string, n?: string, f?: string) => void) {
  const seen = new Set<string>();
  list.forEach((x, i) => {
    if (!x.id || !/^[a-z0-9_]+$/.test(x.id)) p(`id '${x.id}' must be lowercase letters, digits, _`, node, `${field}[${i}].id`);
    if (seen.has(x.id)) p(`duplicate id '${x.id}'`, node, `${field}[${i}].id`);
    seen.add(x.id);
  });
}

function textKey(input: ValidateInput, key: string, graph: string, node: string, problems: Problem[]) {
  if (input.localisation && lookup(input.localisation, key) === undefined) {
    problems.push({ graph, node, message: `no text for '${key}'`, severity: 'warning' });
  }
}

export function lookup(tree: Record<string, unknown>, key: string): unknown {
  let cur: unknown = tree;
  for (const part of key.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
