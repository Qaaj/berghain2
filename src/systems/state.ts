export type WeatherKind = 'clear' | 'rain' | 'snow' | 'wind';
// A street with a U-Bahn station under it; the train runs between them
export type District = 'neukoelln' | 'fhain';

// A new game (OG player_model)
const fresh = () => ({
  health: 100,
  mana: 5,
  isAlive: true,
  inventory: [] as string[],
  // Pickups already taken, one entry per placement ("<place>:<spot>" from close-ups, "<shop>:<item>@x,y" indoors),
  // so each copy stays taken even after the item leaves the inventory (a returned bottle doesn't respawn)
  looted: [] as string[],
  // Things NPCs remember about you, set by conversation answers (content/dialogue/*.graph.json), e.g. "dealer.met"
  flags: [] as string[],
  chapter: 1, // set by the story graph (content/story/story.graph.json)
  money: 0, // in cents
  time: 0, // minutes into the night, from 22:00 to 06:00 (systems/clock.ts)
  night: 1, // how many nights you've been trying
  // Story and missions: machine id -> the step it's on, or "done" / "failed" (FlowState in src/graph/types.ts)
  missions: {} as Record<string, string>,
  // Where to put the player when coming back to the street (null = the level's start marker)
  streetX: null as number | null,
  // Street weather persists while you're indoors; null until the street picks the first one
  weather: null as WeatherKind | null,
  weatherLeft: 0, // ms of street time until the weather turns
  wet: 0, // how wet the streets are, 0..1: rain soaks them, afterwards they dry slowly
  streetTime: 0, // ms spent on the streets
  // Empties standing around (systems/street/bottles.ts): spot -> the streetTime from which there's a new one
  bottles: {} as Record<string, number>,
});
export type PlayerState = ReturnType<typeof fresh>;

// Shared across scenes; always this one object, the flow runtime holds on to it
export const playerState = fresh();

/** Back to a new game, or to a saved one. */
export function setState(saved: Partial<PlayerState> = {}) {
  Object.assign(playerState, fresh(), saved);
}

/** You slept through the day. You keep your things and people remember you, but the ticket was for last night. */
export function nextNight() {
  const { inventory, night } = playerState;
  Object.assign(playerState, {
    time: 0,
    night: night + 1,
    inventory: inventory.filter((item) => item !== 'ticket'),
    streetX: null,
    weather: null,
    bottles: {}, // people had a whole evening to leave new ones
  });
  resetPlayer();
}

export function resetPlayer() {
  playerState.health = 100;
  playerState.isAlive = true;
}
