import type { DialogueBranch, DialogueChoice, GraphKind, GraphNode, MachineExit, PlaceBranch } from './types';

// Node type definitions: what a node looks like (title, colour, sockets, params) independent of how it runs. The editor
// renders any node from its definition; the flow runtime (runtime.ts) and the pipeline evaluator (tools/graph/) give
// the types their behaviour. Pipeline node types are registered from src/graph/pipeline-nodes.ts.

// Socket value types. Edges may only connect matching types ('any' matches everything). Colours follow the editor.
export type SocketType = 'flow' | 'image' | 'text' | 'number' | 'color' | 'palette' | 'any';

export const SOCKET_COLORS: Record<SocketType, string> = {
  flow: '#c9b8f0',
  image: '#e08a3c',
  text: '#9fd36b',
  number: '#8fb4e8',
  color: '#e8c35a',
  palette: '#e86a8f',
  any: '#9a9a9a',
};

export interface SocketDef {
  name: string;
  type: SocketType;
  label?: string;
  multi?: boolean; // an input that accepts several edges (flow inputs always do)
  optional?: boolean; // pipeline inputs: may stay unconnected (the others are required)
}

export type ParamType =
  | 'string'
  | 'text' // multi-line
  | 'number'
  | 'boolean'
  | 'enum'
  | 'condition' // expression language, see expr.ts
  | 'number-expr'
  | 'effects'
  | 'event'
  | 'color'
  | 'path' // file path in the repo
  | 'provider' // a provider id, filtered by `capability`
  | 'list'; // array of objects described by `fields`

export interface ParamDef {
  name: string;
  type: ParamType;
  label?: string;
  default?: unknown;
  options?: string[]; // enum
  capability?: string; // provider
  fields?: ParamDef[]; // list
  socketPrefix?: string; // list: each entry gets an output socket `<prefix>:<entry id>`
  doc?: string;
}

export interface NodeTypeDef {
  type: string;
  kinds: GraphKind[];
  title: string;
  category: string; // shown top-right of the node, like "texture" in the reference editor
  color: string;
  doc: string;
  inputs: SocketDef[];
  outputs: SocketDef[];
  params: ParamDef[];
  // Sockets that depend on params (one per choice / branch / exit)
  dynamicOutputs?: (node: GraphNode) => SocketDef[];
}

const FLOW_IN: SocketDef = { name: 'in', type: 'flow', multi: true };

const flowDefs: NodeTypeDef[] = [
  {
    type: 'dialogue.start',
    kinds: ['dialogue'],
    title: 'Start',
    category: 'dialogue',
    color: '#c9b8f0',
    doc: 'Where the conversation begins: the first branch whose condition holds, otherwise else.',
    inputs: [],
    outputs: [],
    params: [
      {
        name: 'branches',
        type: 'list',
        socketPrefix: 'branch',
        fields: [
          { name: 'id', type: 'string' },
          { name: 'when', type: 'condition' },
        ],
      },
    ],
    dynamicOutputs: (n) => [
      ...((n.params.branches as DialogueBranch[] | undefined) ?? []).map((b) => ({ name: `branch:${b.id}`, type: 'flow' as const, label: b.id })),
      { name: 'else', type: 'flow' },
    ],
  },
  {
    type: 'dialogue.line',
    kinds: ['dialogue'],
    title: 'Line',
    category: 'dialogue',
    color: '#9fd36b',
    doc: 'The NPC says talk.<npc>.<node>.line; the player picks one of the choices. A choice without an edge ends the talk.',
    inputs: [FLOW_IN],
    outputs: [],
    params: [
      {
        name: 'choices',
        type: 'list',
        socketPrefix: 'choice',
        fields: [
          { name: 'id', type: 'string' },
          { name: 'when', type: 'condition' },
          { name: 'price', type: 'number-expr' },
          { name: 'do', type: 'effects' },
        ],
      },
    ],
    dynamicOutputs: (n) =>
      ((n.params.choices as DialogueChoice[] | undefined) ?? []).map((c) => ({ name: `choice:${c.id}`, type: 'flow' as const, label: c.id })),
  },
  {
    type: 'machine.start',
    kinds: ['story', 'mission'],
    title: 'Start',
    category: 'machine',
    color: '#c9b8f0',
    doc: 'Entered when the mission is started (or the game starts, for the story).',
    inputs: [],
    outputs: [{ name: 'next', type: 'flow' }],
    params: [],
  },
  {
    type: 'machine.step',
    kinds: ['story', 'mission'],
    title: 'Step',
    category: 'machine',
    color: '#8fb4e8',
    doc: 'Runs `enter` on arrival, then waits until one of its exits fires: its `on` event arrives and its `when` holds.',
    inputs: [FLOW_IN],
    outputs: [],
    params: [
      { name: 'enter', type: 'effects' },
      {
        name: 'exits',
        type: 'list',
        socketPrefix: 'exit',
        fields: [
          { name: 'id', type: 'string' },
          { name: 'on', type: 'event' },
          { name: 'when', type: 'condition' },
          { name: 'do', type: 'effects' },
        ],
      },
    ],
    dynamicOutputs: (n) =>
      ((n.params.exits as MachineExit[] | undefined) ?? []).map((e) => ({ name: `exit:${e.id}`, type: 'flow' as const, label: e.id })),
  },
  {
    type: 'machine.end',
    kinds: ['story', 'mission'],
    title: 'End',
    category: 'machine',
    color: '#e08a3c',
    doc: 'Finishes the mission with an outcome after running `enter`.',
    inputs: [FLOW_IN],
    outputs: [],
    params: [
      { name: 'enter', type: 'effects' },
      { name: 'outcome', type: 'enum', options: ['done', 'failed'], default: 'done' },
    ],
  },
];

// Branch rows shared by place.enter and place.interact: the first row whose `when` holds runs its `do` and follows its
// socket; otherwise `else` runs and the else socket is followed. A socket without an edge just ends there.
const placeBranches: ParamDef[] = [
  {
    name: 'branches',
    type: 'list',
    socketPrefix: 'branch',
    fields: [
      { name: 'id', type: 'string' },
      { name: 'when', type: 'condition' },
      { name: 'do', type: 'effects' },
    ],
  },
  { name: 'else', type: 'effects', label: 'else do', doc: 'effects when no branch holds' },
];

const branchOutputs = (n: GraphNode) => [
  ...((n.params.branches as PlaceBranch[] | undefined) ?? []).map((b) => ({ name: `branch:${b.id}`, type: 'flow' as const, label: b.id })),
  { name: 'else', type: 'flow' as const },
];

const placeDefs: NodeTypeDef[] = [
  {
    type: 'place.enter',
    kinds: ['place'],
    title: 'Enter',
    category: 'place',
    color: '#c9b8f0',
    doc: 'Runs when the scene starts: the first branch whose condition holds (its effects, then its edge), otherwise else. Welcome and level-name messages go here as message() effects.',
    inputs: [],
    outputs: [],
    params: placeBranches,
    dynamicOutputs: branchOutputs,
  },
  {
    type: 'place.interact',
    kinds: ['place'],
    title: 'Interact',
    category: 'place',
    color: '#e8c35a',
    doc: 'The action button near `target` (interior zone id, street/platform marker, npc.<role>, door.<marker>, block.<tile block>). `prompt` is the text key of the label shown near it. Branches like Enter.',
    inputs: [],
    outputs: [],
    params: [
      { name: 'target', type: 'string', doc: 'the interactable as the scene names it' },
      { name: 'prompt', type: 'string', doc: 'text key of the action label, prompt.<verb>' },
      ...placeBranches,
    ],
    dynamicOutputs: branchOutputs,
  },
  {
    type: 'place.say',
    kinds: ['place'],
    title: 'Say',
    category: 'place',
    color: '#9fd36b',
    doc: 'A speech bubble with place.<place>.<node>, or the shared key in `text` ("a|b" picks one at random). `do` runs when it is said and the text sees the result; {name} shows a var in euros, {money} the wallet. `then` follows after the bubble.',
    inputs: [FLOW_IN],
    outputs: [{ name: 'then', type: 'flow' }],
    params: [
      { name: 'text', type: 'string', doc: 'a shared text key (place.shared.<line>) instead of place.<place>.<node>; empty: its own' },
      { name: 'speaker', type: 'enum', options: ['target', 'player', 'keeper'], default: 'target' },
      { name: 'ms', type: 'number', doc: 'how long the bubble stays (empty: the scene default)' },
      { name: 'do', type: 'effects' },
      {
        name: 'vars',
        type: 'list',
        fields: [
          { name: 'id', type: 'string' },
          { name: 'value', type: 'number-expr' },
        ],
      },
    ],
  },
  {
    type: 'place.talk',
    kinds: ['place'],
    title: 'Talk',
    category: 'place',
    color: '#c9b8f0',
    doc: 'Opens the conversation with `npc` (content/dialogue/<npc>), for someone who is part of the scenery: the bouncer at the door, the DJ behind the counter. NPCs with a marker of their own on the street need no node.',
    inputs: [FLOW_IN],
    outputs: [],
    params: [{ name: 'npc', type: 'string', doc: 'a dialogue graph id' }],
  },
  {
    type: 'place.inspect',
    kinds: ['place'],
    title: 'Inspect',
    category: 'place',
    color: '#e08a3c',
    doc: 'Opens the close-up over inspect_<art>. Spots are native-pixel rects; text at place.<place>.<node>.title / .intro / .<spot>.look / .use / .take. A spot with an item is taken once per placement.',
    inputs: [FLOW_IN],
    outputs: [],
    params: [
      { name: 'art', type: 'string', doc: 'texture inspect_<art> (public/assets/inspect/<art>.png)' },
      {
        name: 'spots',
        type: 'list',
        fields: [
          { name: 'id', type: 'string' },
          { name: 'x', type: 'number' },
          { name: 'y', type: 'number' },
          { name: 'w', type: 'number' },
          { name: 'h', type: 'number' },
          { name: 'item', type: 'string' },
          { name: 'when', type: 'condition' },
          { name: 'do', type: 'effects' },
        ],
      },
    ],
  },
];

const defs = new Map<string, NodeTypeDef>();
for (const d of [...flowDefs, ...placeDefs]) defs.set(d.type, d);

export function registerNodeTypes(list: NodeTypeDef[]) {
  for (const d of list) defs.set(d.type, d);
}

export function nodeDef(type: string): NodeTypeDef | undefined {
  return defs.get(type);
}

export function allNodeDefs(): NodeTypeDef[] {
  return [...defs.values()];
}

export function outputsOf(node: GraphNode): SocketDef[] {
  const d = defs.get(node.type);
  if (!d) return [];
  return [...d.outputs, ...(d.dynamicOutputs?.(node) ?? [])];
}

export function inputsOf(node: GraphNode): SocketDef[] {
  return defs.get(node.type)?.inputs ?? [];
}
