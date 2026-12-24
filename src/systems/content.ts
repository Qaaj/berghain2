import * as Phaser from 'phaser';
import { MessageType } from '../config';
import type { Effect } from '../graph/expr';
import { FlowRuntime } from '../graph/runtime';
import { fillVars, variants } from '../graph/places';
import type { Graph, MessageSize, PlaceStep, Registry } from '../graph/types';
import { notePassed } from './clock';
import type { MessageQueue } from './messages';
import { playerState, setState } from './state';
import { localise } from './text';

// The story, missions, conversations and places under content/ (docs/content-graphs.md), run by one FlowRuntime over
// playerState. Game code tells it what happened (flow.changed() after touching the inventory or wallet, flow.emit()
// for events of its own), scenes ask the place graphs what to show (enterPlace, flow.interact) and the graphs decide
// what follows; their messages go to whichever scene is in front.

const graphs = () => Object.values(import.meta.glob<Graph>('/content/**/*.graph.json', { eager: true, import: 'default' }));
const registry = () => Object.values(import.meta.glob<Registry>('/content/registry.json', { eager: true, import: 'default' }))[0];

const SIZE: Record<MessageSize, number> = { small: MessageType.SMALL, medium: MessageType.MEDIUM, large: MessageType.LARGE };

type Listener = (e: Effect, source: string) => void;

// Lives across hot reloads of this module (below), so the game keeps its runtime, scenes and listeners
interface Live {
  flow: FlowRuntime;
  sinks: { scene: Phaser.Scene; queue: MessageQueue }[];
  pending: { key: string; size: MessageSize }[]; // messages from before any scene could show them
  capture: { scene: Phaser.Scene; queue: MessageQueue } | null; // a scene that is still being created, taking its own place's messages
  listeners: Set<Listener>;
  game: Phaser.Game | null;
}

const reloaded = !!import.meta.hot?.data.live;
const live: Live = import.meta.hot?.data.live ?? {
  flow: new FlowRuntime(graphs(), registry(), playerState),
  sinks: [],
  pending: [],
  capture: null,
  listeners: new Set(),
  game: null,
};
if (import.meta.hot) import.meta.hot.data.live = live;
live.flow.host = {
  effect: (e, source) => {
    if (e.fn === 'message') show(e.key, e.size);
    if (e.fn === 'pass') notePassed(e.n);
    for (const l of live.listeners) l(e, source);
  },
};

export const flow = live.flow;

// The newest scene that is running (an overlay over a paused street wins), or nobody between scenes
function front() {
  for (let i = live.sinks.length - 1; i >= 0; i--) if (live.sinks[i].scene.sys.isActive()) return live.sinks[i];
  return null;
}

function show(key: string, size: MessageSize) {
  if (live.capture) {
    live.capture.queue.show(localise(live.capture.scene, key), SIZE[size]);
    return;
  }
  const sink = front();
  if (sink) sink.queue.show(localise(sink.scene, key), SIZE[size]);
  else live.pending.push({ key, size });
}

// A scene's title messages: graph messages show here while it's in front. Register after the scene's own opening
// messages, so held-back ones (the chapter at the start of a game) come after them.
export function showFlowMessages(scene: Phaser.Scene, queue: MessageQueue) {
  live.game = scene.game;
  live.sinks.push({ scene, queue });
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    live.sinks = live.sinks.filter((s) => s.scene !== scene);
  });
  for (const m of live.pending.splice(0)) queue.show(localise(scene, m.key), SIZE[m.size]);
}

// A location's scene starts: its place graph's arrival messages (welcome, level name) come first, then the held-back
// flow messages (the chapter at the start of a game). Returns the bubbles/close-ups the place wants played, if any.
// `here` is what here() sees, e.g. the station and 'arriving' on a platform.
export function enterPlace(scene: Phaser.Scene, queue: MessageQueue, place: string, here: string[] = []): PlaceStep[] {
  live.capture = { scene, queue };
  let steps: PlaceStep[];
  try {
    steps = flow.enter(place, here);
  } finally {
    live.capture = null;
  }
  showFlowMessages(scene, queue);
  return steps;
}

// The text of a place.say step as the player sees it: one random variant, vars in euros, {money} the wallet
export function sayText(scene: Phaser.Scene, step: Extract<PlaceStep, { kind: 'say' }>) {
  return fillVars(Phaser.Utils.Array.GetRandom(variants(localise(scene, step.key))), step.vars);
}

// Every effect the runtime applies, with where it came from ("dialogue:jule", "mission:jule_errand", "story:story")
export function onFlowEffect(scene: Phaser.Scene, listener: Listener) {
  live.listeners.add(listener);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => live.listeners.delete(listener));
}

export function newGame() {
  setState();
  flow.boot();
}

if (import.meta.hot) {
  // Editing a graph (by hand, in the editor or by an agent) swaps it in; missions stay at the step they're on
  import.meta.hot.accept();
  if (reloaded) {
    live.flow.registry = registry();
    live.flow.load(graphs());
    live.flow.changed();
  }

  // The editor writes new lines into data.json; the next conversation reads them from the cache
  import.meta.hot.on('berghain:text', async () => {
    if (!live.game) return;
    const res = await fetch(`${import.meta.env.BASE_URL}assets/localisation/data.json`, { cache: 'no-store' });
    live.game.cache.json.add('text', await res.json());
  });
}
