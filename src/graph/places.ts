// Conventions for place graphs (docs/content-graphs.md, "Places") shared by the scenes, the validator, the simulator
// and the editor, so the name a scene gives an interactable and the name a graph targets can't drift apart.

// --- Text keys -------------------------------------------------------------------------------------------------------

// place.say: the bubble's text ("a|b" variants). `text` points the node at a shared line instead (place.shared.*), so
// the cat or a street person says the same thing everywhere without a copy per place.
export const ownSayKey = (place: string, node: string) => `place.${place}.${node}`;
export const sayKey = (place: string, node: { id: string; params: Record<string, unknown> }) =>
  typeof node.params.text === 'string' && node.params.text.trim() ? node.params.text.trim() : ownSayKey(place, node.id);
export const SHARED_TEXT = 'place.shared.';
// place.inspect: title, intro, and <spot>.look / .use / .take
export const inspectKey = (place: string, node: string, sub: string) => `place.${place}.${node}.${sub}`;

// machine.step, for a mission or the story: the goal line the HUD shows while it's at that step
export const stepKey = (machine: string, step: string) => `missions.${machine}.${step}`;

export const euros = (cents: number) => (cents / 100).toFixed(2);

export const variants = (text: string) => text.split('|').map((v) => v.trim());

// {name} -> the var in euros; unknown placeholders stay as they are so a typo shows in the game
export function fillVars(text: string, vars: Record<string, number>) {
  return text.replace(/\{([a-z0-9_]+)\}/g, (all, name: string) => (name in vars ? euros(vars[name]) : all));
}

export const placeholders = (text: string) => [...text.matchAll(/\{([a-z0-9_]+)\}/g)].map((m) => m[1]);

// --- Targets ---------------------------------------------------------------------------------------------------------

// Markers the scenes handle themselves: where you start, doors and stairs that lead somewhere, burning bins. (The
// train is the scene's too, but the place graph decides whether you may get on.) NPCs with a dialogue graph are talked to in the Talk overlay, not through a place.
export const NAV_MARKERS = ['start', 'door', 'djdoor', 'ubahn', 'exit', 'fire'];
// The OG street people: a sprite frame each, and a greet/reply exchange in the place graph
export const NPC_ROLES = ['smoker', 'weirdo', 'cop'] as const;
// Doors that don't lead anywhere (yet): the place graph decides what happens
export const CLOSED_DOORS = ['berghain'];

// The place.interact target for a street or platform marker, or null when it isn't place content
export function markerTarget(name: string, talkers: string[]): string | null {
  if (NAV_MARKERS.includes(name) || talkers.includes(name)) return null;
  if ((NPC_ROLES as readonly string[]).includes(name)) return `npc.${name}`;
  if (CLOSED_DOORS.includes(name)) return `door.${name}`;
  return name;
}

// An interior's interaction zone (art/scripts/build_<shop>_map.py); "exit" leaves the room
export const zoneTarget = (id: string) => (id === 'exit' ? null : id);

// Any copy of a tile block is interactable when a place.interact targets block.<name>
export const BLOCK_PREFIX = 'block.';
