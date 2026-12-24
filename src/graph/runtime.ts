import { cachedEffects, cachedExpr, evaluate, resolveEffect, type Effect, type EvalEnv } from './expr';
import { sayKey, stepKey } from './places';
import type {
  DialogueBranch,
  DialogueChoice,
  FlowState,
  Graph,
  GraphNode,
  MachineEndParams,
  MachineExit,
  MachineStepParams,
  InspectSpot,
  PlaceBranchParams,
  PlaceInspectParams,
  PlaceInteractParams,
  PlaceSayParams,
  PlaceStep,
  PlaceTalkParams,
  Registry,
} from './types';

// Interprets flow graphs (docs/content-graphs.md). Pure logic over a FlowState: the game hands in its playerState and a
// host that shows what happened (messages, wallet), the editor's simulate panel hands in a scratch state. Effects are
// applied here so the game and the simulator can't disagree about what a choice does.

export interface RuntimeHost {
  // Called after each effect has been applied to the state, so the host can show it
  effect?(e: Effect, source: string): void;
}

export interface OfferedChoice {
  id: string;
  price: number; // cents, 0 when free
  pays: number; // cents the choice hands the player (sum of pay() effects), for display
  affordable: boolean;
}

export interface PickResult {
  next: string | null; // node to go to, null = conversation over
  broke: boolean;
}

const MAX_STEPS = 100; // per settle(): guards against exit loops that always hold
const MAX_SAYS = 50; // per place script: guards against say nodes chained in a circle

export interface PlaceTarget {
  target: string;
  prompt: string; // text key
  node: string;
}

export class FlowRuntime {
  private graphs = new Map<string, Graph>();
  private nodes = new Map<string, Map<string, GraphNode>>();
  private queue: string[] = [];
  private settling = false;

  constructor(
    graphs: Graph[],
    public registry: Registry,
    public state: FlowState,
    public host: RuntimeHost = {},
  ) {
    this.load(graphs);
  }

  // Swap the content (live reload from the editor). Machine state is kept by node id, so editing a step's text or
  // exits leaves an in-progress mission where it is.
  load(graphs: Graph[]) {
    this.graphs.clear();
    this.nodes.clear();
    for (const g of graphs) {
      this.graphs.set(`${g.kind}:${g.id}`, g);
      this.nodes.set(`${g.kind}:${g.id}`, new Map(g.nodes.map((n) => [n.id, n])));
    }
  }

  private here: string[] = [];

  private env(): EvalEnv {
    return { state: this.state, registry: this.registry, here: this.here };
  }

  private test(cond: string | undefined) {
    return !cond?.trim() || !!evaluate(cachedExpr(cond), this.env());
  }

  private target(g: Graph, from: string, socket: string): string | null {
    const e = g.edges.find((x) => x.from[0] === from && x.from[1] === socket);
    return e ? e.to[0] : null;
  }

  // --- Dialogue ----------------------------------------------------------------------------------------------------

  hasDialogue(npc: string) {
    return this.graphs.has(`dialogue:${npc}`);
  }

  dialogueNpcs() {
    return [...this.graphs.values()].filter((g) => g.kind === 'dialogue').map((g) => g.id);
  }

  // NPCs a place opens the conversation with (place.talk): they're part of the scenery, not a sprite of their own
  placeNpcs() {
    return [...this.graphs.values()].flatMap((g) => g.nodes.filter((n) => n.type === 'place.talk').map((n) => (n.params as PlaceTalkParams).npc ?? ''));
  }

  private dialogue(npc: string) {
    const g = this.graphs.get(`dialogue:${npc}`);
    if (!g) throw new Error(`no dialogue graph '${npc}'`);
    return g;
  }

  // The first line node of a conversation, following the start node's branches
  startNode(npc: string): string {
    const g = this.dialogue(npc);
    const start = g.nodes.find((n) => n.type === 'dialogue.start');
    if (!start) throw new Error(`dialogue '${npc}' has no start node`);
    const branches = (start.params.branches as DialogueBranch[] | undefined) ?? [];
    const hit = branches.find((b) => this.test(b.when));
    const next = this.target(g, start.id, hit ? `branch:${hit.id}` : 'else');
    if (!next) throw new Error(`dialogue '${npc}': start branch '${hit?.id ?? 'else'}' leads nowhere`);
    return next;
  }

  brokeNode(npc: string): string | null {
    return (this.dialogue(npc).meta?.broke as string | undefined) ?? null;
  }

  choices(npc: string, nodeId: string): OfferedChoice[] {
    const node = this.nodes.get(`dialogue:${npc}`)?.get(nodeId);
    if (!node) throw new Error(`dialogue '${npc}' has no node '${nodeId}'`);
    return ((node.params.choices as DialogueChoice[] | undefined) ?? [])
      .filter((c) => this.test(c.when))
      .map((c) => {
        const price = c.price?.trim() ? (evaluate(cachedExpr(c.price), this.env()) as number) : 0;
        const pays = c.do?.trim()
          ? cachedEffects(c.do).reduce(
              (sum, a) => (a.k === 'call' && a.fn === 'pay' ? sum + (evaluate(a.args[0], this.env()) as number) : sum),
              0,
            )
          : 0;
        return { id: c.id, price, pays, affordable: price <= this.state.money };
      });
  }

  pick(npc: string, nodeId: string, choiceId: string): PickResult {
    const g = this.dialogue(npc);
    const node = this.nodes.get(`dialogue:${npc}`)!.get(nodeId)!;
    const choice = ((node.params.choices as DialogueChoice[]) ?? []).find((c) => c.id === choiceId);
    if (!choice) throw new Error(`dialogue '${npc}.${nodeId}' has no choice '${choiceId}'`);
    const price = choice.price?.trim() ? (evaluate(cachedExpr(choice.price), this.env()) as number) : 0;
    if (price > this.state.money) return { next: this.brokeNode(npc), broke: true };
    if (price) this.apply({ fn: 'charge', n: price }, `dialogue:${npc}`);
    this.run(choice.do, `dialogue:${npc}`);
    const next = this.target(g, nodeId, `choice:${choiceId}`);
    this.settle();
    return { next, broke: false };
  }

  // --- Places ------------------------------------------------------------------------------------------------------

  places() {
    return [...this.graphs.values()].filter((g) => g.kind === 'place').map((g) => g.id);
  }

  hasPlace(place: string) {
    return this.graphs.has(`place:${place}`);
  }

  // Every interactable a place graph handles, for the scene to put prompts on
  placeTargets(place: string): PlaceTarget[] {
    const g = this.graphs.get(`place:${place}`);
    if (!g) return [];
    return g.nodes
      .filter((n) => n.type === 'place.interact' && (n.params as PlaceInteractParams).target)
      .map((n) => ({ target: (n.params as PlaceInteractParams).target!, prompt: (n.params as PlaceInteractParams).prompt ?? '', node: n.id }));
  }

  // Textures the close-ups need: each inspect node's art, and inspect_<art>_<item> for the spots you can take
  inspectArt(): string[] {
    const out = new Set<string>();
    for (const g of this.graphs.values()) {
      if (g.kind !== 'place') continue;
      for (const n of g.nodes) {
        const p = n.params as PlaceInspectParams;
        if (n.type !== 'place.inspect' || !p.art) continue;
        out.add(p.art);
        for (const s of p.spots ?? []) if (s.item) out.add(`${p.art}_${s.item}`);
      }
    }
    return [...out];
  }

  // The scene started: what to show (messages arrive through the host as message() effects, before the steps)
  enter(place: string, here: string[] = []): PlaceStep[] {
    const g = this.graphs.get(`place:${place}`);
    const node = g?.nodes.find((n) => n.type === 'place.enter');
    if (!g || !node) return [];
    return this.inPlace(here, () => this.script(g, this.branch(g, node.id)));
  }

  // The action button near `target`: the bubbles and close-ups to play, or null when the place has no node for it
  interact(place: string, target: string, here: string[] = []): PlaceStep[] | null {
    const g = this.graphs.get(`place:${place}`);
    const node = g?.nodes.find((n) => n.type === 'place.interact' && (n.params as PlaceInteractParams).target === target);
    if (!g || !node) return null;
    return this.inPlace(here, () => this.script(g, this.branch(g, node.id)));
  }

  // The hotspots of a close-up that are there right now (their `when` holds)
  inspectSpots(place: string, nodeId: string, here: string[] = []): InspectSpot[] {
    const node = this.nodes.get(`place:${place}`)?.get(nodeId);
    if (!node || node.type !== 'place.inspect') throw new Error(`place '${place}' has no inspect node '${nodeId}'`);
    return this.inPlace(here, () => ((node.params as PlaceInspectParams).spots ?? []).filter((s) => this.test(s.when)));
  }

  // A hotspot was used: its item goes into the inventory and its effects run. Which placement it was taken from is
  // the scene's business (playerState.looted).
  inspectUse(place: string, nodeId: string, spotId: string, here: string[] = []): InspectSpot {
    const spot = this.inspectSpots(place, nodeId, here).find((s) => s.id === spotId);
    if (!spot) throw new Error(`place '${place}.${nodeId}' has no spot '${spotId}' here`);
    this.inPlace(here, () => {
      if (spot.item) this.apply({ fn: 'give', id: spot.item }, `place:${place}`);
      this.run(spot.do, `place:${place}`);
    });
    return spot;
  }

  private inPlace<T>(here: string[], fn: () => T): T {
    this.here = here;
    try {
      const out = fn();
      this.settle();
      return out;
    } finally {
      this.here = [];
    }
  }

  // An enter or interact node: the first branch that holds runs its effects; returns where its edge goes
  private branch(g: Graph, nodeId: string): string | null {
    const p = this.nodes.get(`place:${g.id}`)!.get(nodeId)!.params as PlaceBranchParams;
    const hit = (p.branches ?? []).find((b) => this.test(b.when));
    this.run(hit ? hit.do : p.else, `place:${g.id}`);
    return this.target(g, nodeId, hit ? `branch:${hit.id}` : 'else');
  }

  private script(g: Graph, from: string | null): PlaceStep[] {
    const out: PlaceStep[] = [];
    const nodes = this.nodes.get(`place:${g.id}`)!;
    for (let id = from, n = 0; id; n++) {
      if (n >= MAX_SAYS) throw new Error(`place '${g.id}': say nodes keep leading to each other`);
      const node = nodes.get(id);
      if (!node) throw new Error(`place '${g.id}' has no node '${id}'`);
      if (node.type === 'place.inspect') {
        out.push({ kind: 'inspect', place: g.id, node: id, art: (node.params as PlaceInspectParams).art ?? '' });
        break;
      }
      if (node.type === 'place.talk') {
        const npc = (node.params as PlaceTalkParams).npc ?? '';
        this.dialogue(npc); // throws when there is none
        out.push({ kind: 'talk', node: id, npc });
        break;
      }
      if (node.type !== 'place.say') break;
      const p = node.params as PlaceSayParams;
      // Vars first: "+0.75" for the three bottles you had before `do` took them. {money} is what you have after it.
      const vars: Record<string, number> = {};
      for (const v of p.vars ?? []) if (v.value?.trim()) vars[v.id] = evaluate(cachedExpr(v.value), this.env()) as number;
      this.run(p.do, `place:${g.id}`);
      vars.money ??= this.state.money;
      out.push({ kind: 'say', node: id, speaker: p.speaker ?? 'target', key: sayKey(g.id, node), vars, ...(p.ms !== undefined && { ms: p.ms }) });
      id = this.target(g, id, 'then');
    }
    return out;
  }

  // --- Story and missions --------------------------------------------------------------------------------------------

  // Called once per new game: starts every machine marked autostart (the story)
  boot() {
    for (const g of this.graphs.values()) {
      if ((g.kind === 'story' || g.kind === 'mission') && g.meta?.autostart && this.state.missions[g.id] === undefined) {
        this.startMachine(g.id);
      }
    }
    this.settle();
  }

  // Game code announces something happened (registry.events lists the ones it emits)
  emit(event: string) {
    this.queue.push(event);
    this.settle();
  }

  // Game code changed the state directly (picked something up): re-check condition-only exits
  changed() {
    this.settle();
  }

  // What the player is supposed to be doing: the text key of the step each unfinished machine is at, the story's first
  goals(): string[] {
    const active = Object.entries(this.state.missions).filter(([, at]) => at !== 'done' && at !== 'failed');
    const story = (id: string) => (this.graphs.has(`story:${id}`) ? 0 : 1);
    return active.sort(([a], [b]) => story(a) - story(b)).map(([id, at]) => stepKey(id, at));
  }

  // Whether a saved game still fits these graphs: every machine is at a step that exists
  fits(missions: Record<string, string>) {
    return Object.entries(missions).every(([id, at]) => {
      const g = this.machine(id);
      return !!g && (at === 'done' || at === 'failed' || g.nodes.some((n) => n.id === at && n.type === 'machine.step'));
    });
  }

  private machine(id: string): Graph | undefined {
    return this.graphs.get(`mission:${id}`) ?? this.graphs.get(`story:${id}`);
  }

  machineIds() {
    return [...this.graphs.values()].filter((g) => g.kind === 'mission' || g.kind === 'story').map((g) => g.id);
  }

  private startMachine(id: string) {
    const g = this.machine(id);
    if (!g) throw new Error(`no mission '${id}'`);
    if (this.state.missions[id] !== undefined) return; // missions run once
    const start = g.nodes.find((n) => n.type === 'machine.start');
    const first = start && this.target(g, start.id, 'next');
    if (!first) throw new Error(`mission '${id}' has no start edge`);
    this.enterStep(g, first);
  }

  private enterStep(g: Graph, nodeId: string) {
    const node = this.nodes.get(`${g.kind}:${g.id}`)!.get(nodeId);
    if (!node) throw new Error(`${g.kind} '${g.id}' has no node '${nodeId}'`);
    if (node.type === 'machine.end') {
      const p = node.params as MachineEndParams;
      this.state.missions[g.id] = p.outcome ?? 'done';
      this.run(p.enter, `${g.kind}:${g.id}`);
      return;
    }
    this.state.missions[g.id] = nodeId;
    this.run((node.params as MachineStepParams).enter, `${g.kind}:${g.id}`);
  }

  // Advance machines until nothing moves. Each queued event gets one pass where `on` exits can match it; between
  // events, exits without `on` fire as soon as their condition holds.
  private settle() {
    if (this.settling) return; // effects that emit while settling just queue up
    this.settling = true;
    try {
      let steps = 0;
      const pass = (event: string | null) => {
        const heard = new Set<string>(); // machines that already moved on this event
        let moved = true;
        while (moved) {
          moved = false;
          for (const id of Object.keys(this.state.missions)) {
            const how = this.advance(id, heard.has(id) ? null : event);
            if (!how) continue;
            moved = true;
            if (how === 'event') heard.add(id);
            if (++steps > MAX_STEPS) throw new Error('flow runtime: exits keep firing, check for a loop');
          }
        }
      };
      pass(null);
      while (this.queue.length) pass(this.queue.shift()!);
    } finally {
      this.settling = false;
    }
  }

  private advance(id: string, event: string | null): 'event' | 'condition' | false {
    const at = this.state.missions[id];
    if (at === 'done' || at === 'failed') return false;
    const g = this.machine(id);
    const node = g && this.nodes.get(`${g.kind}:${g.id}`)!.get(at);
    if (!g || !node || node.type !== 'machine.step') return false; // graph edited away under a running mission
    const exits = (node.params as MachineStepParams).exits ?? [];
    const exit = exits.find((x: MachineExit) => (x.on ? x.on === event : true) && this.test(x.when));
    if (!exit) return false;
    const next = this.target(g, node.id, `exit:${exit.id}`);
    if (!next) return false; // unconnected exit: the validator flags it, firing it forever would repeat its effects
    this.run(exit.do, `${g.kind}:${g.id}`);
    this.enterStep(g, next);
    return exit.on ? 'event' : 'condition';
  }

  // --- Effects -----------------------------------------------------------------------------------------------------

  private run(effects: string | undefined, source: string) {
    if (!effects?.trim()) return;
    for (const a of cachedEffects(effects)) this.apply(resolveEffect(a, this.env()), source);
  }

  private apply(e: Effect, source: string) {
    const s = this.state;
    switch (e.fn) {
      case 'give':
        s.inventory.push(e.id);
        break;
      case 'take':
        for (let n = 0; n < e.count; n++) {
          const i = s.inventory.lastIndexOf(e.id);
          if (i < 0) break;
          s.inventory.splice(i, 1);
        }
        break;
      case 'pay':
        s.money += e.n;
        break;
      case 'charge':
        s.money -= e.n;
        break;
      case 'set':
        if (!s.flags.includes(e.id)) s.flags.push(e.id);
        break;
      case 'unset':
        s.flags = s.flags.filter((f) => f !== e.id);
        break;
      case 'emit':
        this.queue.push(e.id);
        break;
      case 'start':
        this.startMachine(e.id);
        break;
      case 'chapter':
        s.chapter = e.n;
        break;
      case 'pass':
        s.time += e.n;
        break;
      case 'message':
        break;
    }
    this.host.effect?.(e, source);
  }
}
