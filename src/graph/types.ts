// Content graph file format (docs/content-graphs.md). Shared by the game, the editor, the CLI and the MCP server, so
// this module and everything in src/graph/ must stay free of Phaser, DOM and Node APIs.

export type FlowKind = 'story' | 'mission' | 'dialogue' | 'place';
export type GraphKind = FlowKind | 'pipeline';
export type Family = 'flow' | 'pipeline';

export const familyOf = (kind: GraphKind): Family => (kind === 'pipeline' ? 'pipeline' : 'flow');

export interface GraphNode {
  id: string;
  type: string;
  pos: [number, number];
  params: Record<string, unknown>;
}

// [nodeId, socketName]
export type SocketRef = [string, string];

export interface GraphEdge {
  from: SocketRef;
  to: SocketRef;
}

export interface Graph {
  version: 1;
  id: string;
  kind: GraphKind;
  title?: string;
  notes?: string; // for humans and LLM drafting: tone, intent
  meta?: Record<string, unknown>;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// --- Flow node params --------------------------------------------------------------------------------------------

export interface DialogueBranch {
  id: string;
  when?: string;
}

export interface DialogueChoice {
  id: string;
  when?: string; // condition: only offered when it holds
  price?: string; // number expression in cents, paid when picked; can't afford -> meta.broke
  do?: string; // effects
}

export interface MachineExit {
  id: string;
  on?: string; // event id
  when?: string; // condition
  do?: string; // effects
}

export interface MachineStepParams {
  enter?: string;
  exits?: MachineExit[];
}

export interface MachineEndParams {
  enter?: string;
  outcome?: 'done' | 'failed';
}

// Place graphs (one per location): what the scene shows when you arrive and what each interactable does
export interface PlaceBranch {
  id: string;
  when?: string;
  do?: string; // effects when this branch is taken
}

export interface PlaceBranchParams {
  branches?: PlaceBranch[];
  else?: string; // effects when no branch holds
}

export interface PlaceInteractParams extends PlaceBranchParams {
  target?: string; // the interactable as the scene names it: "pfand", "npc.cop", "door.berghain", "block.bin_black_full"
  prompt?: string; // text key of the action label shown near it, by convention prompt.<verb>
}

export type PlaceSpeaker = 'player' | 'target' | 'keeper';

export interface PlaceVar {
  id: string; // {id} in the text
  value?: string; // number expression in cents, shown as euros
}

export interface PlaceSayParams {
  text?: string; // a shared text key (place.shared.<line>) instead of the node's own place.<place>.<node>
  speaker?: PlaceSpeaker;
  ms?: number;
  do?: string;
  vars?: PlaceVar[];
}

export interface InspectSpot {
  id: string;
  x: number; // native pixels in the close-up art
  y: number;
  w: number;
  h: number;
  item?: string; // taken into the inventory (its sprite inspect_<art>_<item> is drawn at x, y)
  when?: string; // only there while this holds
  do?: string; // effects when used or taken
}

export interface PlaceInspectParams {
  art?: string; // texture inspect_<art>
  spots?: InspectSpot[];
}

// Ends a place script in a conversation (content/dialogue/<npc>), for NPCs who are part of the scenery
export interface PlaceTalkParams {
  npc?: string;
}

// What a place node asks the scene to play, in order (FlowRuntime.enter / interact)
export type PlaceStep =
  | { kind: 'say'; node: string; speaker: PlaceSpeaker; key: string; vars: Record<string, number>; ms?: number }
  | { kind: 'inspect'; place: string; node: string; art: string }
  | { kind: 'talk'; node: string; npc: string };

// --- Registry ------------------------------------------------------------------------------------------------------

export interface RegistryItem {
  price?: number; // cents
  icon?: string; // asset path under public/assets
  notes?: string;
}

export interface Registry {
  items: Record<string, RegistryItem>;
  npcs: Record<string, { notes?: string }>;
  // Events between graphs and game code: ones the code emits itself (so `on` can be checked), and with `game: 'hears'`
  // ones graphs emit for a scene to act on (boarding the train, walking into the club)
  events: Record<string, { notes?: string; game?: 'emits' | 'hears' }>;
  constants: Record<string, number>;
}

// --- State the flow runtime reads and writes ---------------------------------------------------------------------

export interface FlowState {
  inventory: string[];
  flags: string[];
  money: number;
  chapter: number;
  time: number; // minutes into the night, which starts at 22:00 (night.ts)
  // machine id (story id or mission id) -> current step node id, or "done" / "failed"
  missions: Record<string, string>;
}

export type MessageSize = 'small' | 'medium' | 'large';
