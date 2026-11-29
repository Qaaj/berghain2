// Content graph file format (docs/content-graphs.md). Shared by the game, the editor, the CLI and the MCP server, so
// this module and everything in src/graph/ must stay free of Phaser, DOM and Node APIs.

export type FlowKind = 'story' | 'mission' | 'dialogue';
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

// --- Registry ------------------------------------------------------------------------------------------------------

export interface RegistryItem {
  price?: number; // cents
  icon?: string; // asset path under public/assets
  notes?: string;
}

export interface Registry {
  items: Record<string, RegistryItem>;
  npcs: Record<string, { notes?: string }>;
  // Events the game code emits itself (graphs emit their own with emit()); listed so `on` can be checked
  events: Record<string, { notes?: string }>;
  constants: Record<string, number>;
}

// --- State the flow runtime reads and writes ---------------------------------------------------------------------

export interface FlowState {
  inventory: string[];
  flags: string[];
  money: number;
  chapter: number;
  // machine id (story id or mission id) -> current step node id, or "done" / "failed"
  missions: Record<string, string>;
}

export type MessageSize = 'small' | 'medium' | 'large';
