import { cachedExpr, evaluate, type Effect } from './expr';
import { clockText } from './night';
import { fillVars, inspectKey, variants } from './places';
import { FlowRuntime } from './runtime';
import type { FlowState, Graph, PlaceStep, Registry } from './types';

// Runs a flow scenario without the game: a starting state and a script of steps, the same FlowRuntime the game uses.
// The CLI (`npm run graph -- simulate/test`) and the MCP server call it so agents can check a story, mission or
// dialogue change before playing it, and content/tests/*.scenario.json keep the main paths from regressing.
//
// Steps, one per string:
//   boot                         start autostart machines (the story), like a new game
//   talk jule: sure, deal, take  open a conversation and pick these choices in order (fails if one isn't offered)
//   emit jule.delivered          an event arrives (as if the game or a graph emitted it)
//   give weed [n] / take weed    the game changes the inventory (then re-checks condition exits)
//   pay 500 / charge 500 / money 1500
//   time 90                      it is 23:30 now (minutes since 22:00)
//   set jule.met / unset jule.met
//   enter ubahn: neukoelln, arriving     a place's scene starts (after ':' the here() tags the scene passes)
//   interact spati pfand                 the action button at a place's interactable (here tags after ':' too)
//   use neukoelln container bottle       use (or take) a spot in a place's close-up
//   says Price tag: 15.00                the last enter/interact said this (any variant contains it)
//   expect done(jule_errand) && money == 500    a condition that must hold here
//   # comment

export interface Scenario {
  name?: string;
  notes?: string;
  state?: Partial<FlowState>;
  steps: string[];
  // Checked against the final state: numbers and lists exactly (lists ignore order), missions per listed key
  expect?: Partial<FlowState>;
}

export interface SimLogEntry {
  kind: 'step' | 'say' | 'pick' | 'effect' | 'event' | 'mission' | 'info' | 'fail';
  text: string;
}

export interface SimResult {
  ok: boolean; // every step ran, every expect held
  log: SimLogEntry[];
  state: FlowState;
  failures: string[];
  talk?: { npc: string; node: string | null; offered: string[] }; // where the last conversation stopped
  script?: PlaceStep[]; // what the last enter / interact played
}

export interface SimOptions {
  text?: (key: string) => string | undefined; // localisation lookup, for readable lines in the log
}

export const blankState = (): FlowState => ({ inventory: [], flags: [], money: 0, chapter: 0, time: 0, missions: {} });

export function fmtEffect(e: Effect) {
  if (e.fn === 'take' && e.count !== 1) return `take(${e.id}, ${e.count})`;
  if ('id' in e) return `${e.fn}(${e.id})`;
  if ('n' in e) return `${e.fn}(${e.n})`;
  return `message(${e.key}, ${e.size})`;
}

const euros = (c: number) => `${(c / 100).toFixed(2)} €`;

export function simulate(graphs: Graph[], registry: Registry, scenario: Scenario, opts: SimOptions = {}): SimResult {
  const state: FlowState = { ...blankState(), ...structuredClone(scenario.state ?? {}) };
  const log: SimLogEntry[] = [];
  const failures: string[] = [];
  const text = (key: string) => opts.text?.(key)?.split('|')[0];
  const rt = new FlowRuntime(graphs, registry, state, {
    effect: (e, source) => {
      const said = e.fn === 'message' && text(e.key);
      log.push({ kind: e.fn === 'emit' ? 'event' : 'effect', text: `${source}  ${fmtEffect(e)}${said ? `  “${said}”` : ''}` });
    },
  });
  let talk: SimResult['talk'];
  let script: PlaceStep[] | undefined;
  // Every variant of a say step, with its vars filled in
  const lines = (st: PlaceStep) => (st.kind === 'say' ? variants(opts.text?.(st.key) ?? `(${st.key})`).map((v) => fillVars(v, st.vars)) : []);
  const play = (place: string, steps: PlaceStep[]) => {
    script = steps;
    for (const st of steps) {
      if (st.kind === 'talk') log.push({ kind: 'say', text: `${place}: opens the conversation with ${st.npc}` });
      else if (st.kind === 'inspect') log.push({ kind: 'say', text: `${place} [${st.node}]: opens the close-up inspect_${st.art}` });
      else {
        const all = lines(st);
        log.push({ kind: 'say', text: `${place} [${st.node}] ${st.speaker}: “${all[0]}”${all.length > 1 ? ` (+${all.length - 1} variant${all.length > 2 ? 's' : ''})` : ''}` });
      }
    }
    if (!steps.length) log.push({ kind: 'info', text: 'nothing to play' });
  };
  const tags = (rest: string) => {
    const [head, t = ''] = rest.split(':');
    return { words: head.trim().split(/\s+/).filter(Boolean), here: t.split(',').map((x) => x.trim()).filter(Boolean) };
  };
  const say = (npc: string, node: string) => text(`talk.${npc}.${node}.line`) ?? `(${node})`;

  const fail = (msg: string) => {
    failures.push(msg);
    log.push({ kind: 'fail', text: msg });
  };

  for (const raw of scenario.steps) {
    const step = raw.trim();
    if (!step || step.startsWith('#')) continue;
    log.push({ kind: 'step', text: step });
    const before = { ...state.missions };
    const [, verb, rest = ''] = step.match(/^(\S+)\s*(.*)$/)!;
    const arg = rest.trim();
    try {
      switch (verb) {
        case 'boot':
          rt.boot();
          break;
        case 'talk': {
          const [npc, picks = ''] = arg.split(':').map((s) => s.trim());
          if (!npc) throw new Error('talk needs an npc: talk jule: sure, deal');
          let node: string | null = rt.startNode(npc);
          log.push({ kind: 'say', text: `${npc} [${node}]: “${say(npc, node)}”` });
          for (const pick of picks.split(',').map((s) => s.trim()).filter(Boolean)) {
            if (!node) throw new Error(`the conversation is over, can't pick '${pick}'`);
            const offered = rt.choices(npc, node);
            const c = offered.find((x) => x.id === pick);
            if (!c) throw new Error(`${npc}.${node} doesn't offer '${pick}' (offered: ${offered.map((x) => x.id).join(', ') || 'nothing'})`);
            log.push({ kind: 'pick', text: `you [${pick}]: “${text(`talk.${npc}.${node}.${pick}`) ?? pick}”` });
            const r = rt.pick(npc, node, pick);
            if (r.broke) log.push({ kind: 'info', text: `can't afford ${euros(c.price)}, goes to ${r.next ?? 'the end'}` });
            node = r.next;
            if (node) log.push({ kind: 'say', text: `${npc} [${node}]: “${say(npc, node)}”` });
          }
          const offered = node ? rt.choices(npc, node).map((c) => c.id) : [];
          talk = { npc, node, offered };
          log.push({ kind: 'info', text: offered.length ? `still talking at ${node}, offered: ${offered.join(', ')}` : 'conversation over' });
          break;
        }
        case 'emit':
          rt.emit(need(arg, 'emit <event>'));
          break;
        case 'give':
        case 'take': {
          const [item, n = '1'] = need(arg, `${verb} <item> [n]`).split(/\s+/);
          for (let i = 0; i < Number(n); i++) {
            if (verb === 'give') state.inventory.push(item);
            else if (state.inventory.includes(item)) state.inventory.splice(state.inventory.lastIndexOf(item), 1);
            else throw new Error(`the player has no ${item} to take`);
          }
          rt.changed();
          break;
        }
        case 'pay':
        case 'charge':
        case 'money': {
          const n = Number(need(arg, `${verb} <cents>`));
          if (!Number.isFinite(n)) throw new Error(`${verb} needs a number of cents, got '${arg}'`);
          state.money = verb === 'pay' ? state.money + n : verb === 'charge' ? state.money - n : n;
          rt.changed();
          break;
        }
        case 'time': {
          const n = Number(need(arg, 'time <minutes since 22:00>'));
          if (!Number.isFinite(n)) throw new Error(`time needs a number of minutes, got '${arg}'`);
          state.time = n;
          rt.changed();
          break;
        }
        case 'set':
          if (!state.flags.includes(need(arg, 'set <flag>'))) state.flags.push(arg);
          rt.changed();
          break;
        case 'unset':
          state.flags = state.flags.filter((f) => f !== need(arg, 'unset <flag>'));
          rt.changed();
          break;
        case 'enter': {
          const { words, here } = tags(arg);
          if (!words[0]) throw new Error('usage: enter <place>[: here, tags]');
          if (!rt.hasPlace(words[0])) throw new Error(`no place '${words[0]}'`);
          play(words[0], rt.enter(words[0], here));
          break;
        }
        case 'interact': {
          const { words, here } = tags(arg);
          if (words.length !== 2) throw new Error('usage: interact <place> <target>[: here, tags]');
          const steps = rt.interact(words[0], words[1], here);
          if (!steps) throw new Error(`place '${words[0]}' has no interact for '${words[1]}' (has: ${rt.placeTargets(words[0]).map((t) => t.target).join(', ') || 'none'})`);
          play(words[0], steps);
          break;
        }
        case 'use': {
          const { words, here } = tags(arg);
          if (words.length !== 3) throw new Error('usage: use <place> <inspect node> <spot>[: here, tags]');
          const spot = rt.inspectUse(words[0], words[1], words[2], here);
          const sub = spot.item ? 'take' : 'use';
          log.push({ kind: 'say', text: `${words[0]} [${words[1]}.${spot.id}]: “${text(inspectKey(words[0], words[1], `${spot.id}.${sub}`)) ?? '(nothing useful)'}”` });
          break;
        }
        case 'says': {
          const want = need(arg, 'says <text>');
          const said = (script ?? []).flatMap(lines);
          if (!said.some((l) => l.includes(want))) fail(`expected the last script to say “${want}”, it said: ${said.map((l) => `“${l}”`).join(', ') || 'nothing'}`);
          break;
        }
        case 'expect':
          if (!evaluate(cachedExpr(need(arg, 'expect <condition>')), { state, registry })) fail(`expected ${arg}`);
          break;
        default:
          throw new Error(`unknown step '${verb}' (boot, talk, emit, give, take, pay, charge, money, time, set, unset, enter, interact, use, says, expect)`);
      }
    } catch (e) {
      fail(`${step}: ${e instanceof Error ? e.message : String(e)}`);
      break;
    }
    for (const [id, at] of Object.entries(state.missions)) {
      if (before[id] !== at) log.push({ kind: 'mission', text: `${id}: ${before[id] ?? '—'} → ${at}` });
    }
  }

  if (scenario.expect) for (const f of compareState(state, scenario.expect)) fail(f);
  return { ok: !failures.length, log, state, failures, talk, script };
}

function need(arg: string, usage: string) {
  if (!arg) throw new Error(`usage: ${usage}`);
  return arg;
}

const sorted = (a: string[]) => [...a].sort().join(', ');

export function compareState(state: FlowState, want: Partial<FlowState>): string[] {
  const out: string[] = [];
  for (const k of ['money', 'chapter', 'time'] as const) {
    if (want[k] !== undefined && state[k] !== want[k]) out.push(`${k}: expected ${want[k]}, got ${state[k]}`);
  }
  for (const k of ['inventory', 'flags'] as const) {
    if (want[k] !== undefined && sorted(state[k]) !== sorted(want[k]!)) out.push(`${k}: expected [${sorted(want[k]!)}], got [${sorted(state[k])}]`);
  }
  for (const [id, at] of Object.entries(want.missions ?? {})) {
    if (state.missions[id] !== at) out.push(`missions.${id}: expected ${at}, got ${state.missions[id] ?? '(not started)'}`);
  }
  return out;
}

export function formatSim(r: SimResult): string {
  const mark: Record<SimLogEntry['kind'], string> = { step: '>', say: ' ', pick: ' ', effect: '  ·', event: '  ⚡', mission: '  ⇒', info: '  -', fail: '✗' };
  const lines = r.log.map((l) => `${mark[l.kind]} ${l.text}`);
  const s = r.state;
  lines.push('');
  lines.push(`money ${euros(s.money)} (${s.money}), chapter ${s.chapter}, ${clockText(s.time)}`);
  lines.push(`inventory: ${s.inventory.join(', ') || '—'}`);
  lines.push(`flags: ${s.flags.join(', ') || '—'}`);
  lines.push(`missions: ${Object.entries(s.missions).map(([k, v]) => `${k}=${v}`).join(', ') || '—'}`);
  lines.push(r.ok ? '✓ ok' : `✗ ${r.failures.length} failure(s)`);
  return lines.join('\n');
}
