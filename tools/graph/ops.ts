import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as edit from '../../src/graph/edit';
import { FUNCTIONS, SIZES, VARIABLES } from '../../src/graph/expr';
import { allNodeDefs, nodeDef, type NodeTypeDef } from '../../src/graph/nodes';
import { simulate, type Scenario, type SimResult } from '../../src/graph/simulate';
import { inspectKey, sayKey } from '../../src/graph/places';
import type { Graph, GraphKind, GraphNode, InspectSpot, Registry, SocketRef } from '../../src/graph/types';
import { lookup, validate, type Problem } from '../../src/graph/validate';
import { buildDraftPrompt, parseDraft, type Draft } from './draft';
import {
  CONTENT,
  LOCALISATION,
  ROOT,
  graphKey,
  graphPath,
  listGraphFiles,
  loadGraphs,
  parseKey,
  readGraph,
  readGraphFile,
  readLocalisation,
  readRegistry,
  writeGraph,
  writeRegistry,
  writeText,
} from './io';
import { pipelineValidator } from './pipeline';
import { placeValidator } from './places';
import { defaultProvider, getProvider, listProviders } from './providers/index';

// Every content operation the CLI and the MCP server offer (docs/content-graphs.md, decision 6), as plain functions
// over tools/graph/io.ts: read the file, apply a pure edit from src/graph/edit.ts, write it back formatted. Writing
// through io.ts keeps diffs small and lets an open editor live-merge the change.
// Follow-up: tools/graph/vite-plugin.ts still has its own copies of blankGraph and the rename logic; it can call
// createGraph / renameGraph here instead.

export type { Scenario, SimResult };

// Accepts "<kind>:<id>" or a bare id when only one graph has it
export function resolveKey(key: string): string {
  if (key.includes(':')) {
    parseKey(key);
    return key;
  }
  const hits = listGraphFiles()
    .map(readGraphFile)
    .filter((g) => g.id === key);
  if (hits.length === 1) return graphKey(hits[0]);
  if (!hits.length) throw new Error(`no graph '${key}' (see list)`);
  throw new Error(`'${key}' is ambiguous: ${hits.map(graphKey).join(', ')}`);
}

export const getGraph = (key: string): Graph => readGraph(resolveKey(key));

function change<T>(key: string, fn: (g: Graph) => T): { graph: Graph; result: T; path: string } {
  const g = getGraph(key);
  const result = fn(g);
  const path = relative(ROOT, writeGraph(g));
  return { graph: g, result, path };
}

// --- graphs --------------------------------------------------------------------------------------------------------

export interface GraphInfo {
  key: string;
  kind: GraphKind;
  id: string;
  title: string;
  nodes: number;
  edges: number;
  path: string;
}

export function listGraphs(kind?: GraphKind): GraphInfo[] {
  return listGraphFiles()
    .map((f) => ({ f, g: readGraphFile(f) }))
    .filter(({ g }) => !kind || g.kind === kind)
    .map(({ f, g }) => ({ key: graphKey(g), kind: g.kind, id: g.id, title: g.title ?? g.id, nodes: g.nodes.length, edges: g.edges.length, path: relative(ROOT, f) }));
}

export function showGraph(key: string, lang = 'en'): string {
  const tree = (readLocalisation()[lang] ?? {}) as Record<string, unknown>;
  return edit.summarize(getGraph(key), (k) => {
    const v = lookup(tree, k);
    return typeof v === 'string' ? v : undefined;
  });
}

export function createGraph(kind: GraphKind, id: string, title?: string): Graph {
  if (!['story', 'mission', 'dialogue', 'place', 'pipeline'].includes(kind)) throw new Error(`kind must be story, mission, dialogue, place or pipeline`);
  if (!edit.ID.test(id)) throw new Error('id must be lowercase letters, digits and _');
  if (existsSync(graphPath(kind, id))) throw new Error(`${kind}:${id} already exists`);
  const g = edit.blankGraph(kind, id, title);
  writeGraph(g);
  return g;
}

export function deleteGraph(key: string) {
  const { kind, id } = parseKey(resolveKey(key));
  unlinkSync(graphPath(kind, id));
}

// Graph-level fields: title, notes, meta.<x> (null removes)
export function setGraphField(key: string, path: string, value: unknown) {
  if (!/^(title|notes|meta(\..+)?)$/.test(path)) throw new Error(`graph fields are title, notes and meta.<name>`);
  return change(key, (g) => edit.setPath(g, path, value));
}

// Where a graph's text lives in localisation, keyed by graph id
export const TEXT_BRANCH: Partial<Record<GraphKind, string>> = { dialogue: 'talk', mission: 'missions', place: 'place' };

// Renames a graph and moves its text keys (talk.<id>.*, missions.<id>.* or place.<id>.*) along
export function renameGraph(key: string, newId: string): Graph {
  const { kind, id: old } = parseKey(resolveKey(key));
  if (!edit.ID.test(newId)) throw new Error('id must be lowercase letters, digits and _');
  if (existsSync(graphPath(kind, newId))) throw new Error(`${kind}:${newId} already exists`);
  const g = readGraph(`${kind}:${old}`);
  g.id = newId;
  writeGraph(g);
  unlinkSync(graphPath(kind, old));
  const branch = TEXT_BRANCH[kind];
  if (branch) moveText(branch, old, newId);
  return g;
}

function moveText(branch: string, from: string, to: string) {
  const loc = readLocalisation();
  let moved = false;
  for (const tree of Object.values(loc)) {
    const sub = tree[branch] as Record<string, unknown> | undefined;
    if (sub && from in sub) {
      sub[to] = sub[from];
      delete sub[from];
      moved = true;
    }
  }
  if (moved) writeFileSync(LOCALISATION, JSON.stringify(loc, null, 2) + '\n');
}

// --- nodes and edges -----------------------------------------------------------------------------------------------

export const addNode = (key: string, a: edit.AddNode) => change(key, (g) => edit.addNode(g, a));

export function updateNode(key: string, nodeId: string, u: edit.UpdateNode) {
  const res = change(key, (g) => edit.updateNode(g, nodeId, u));
  // Dialogue and place nodes keep their text under their id
  const branch = res.graph.kind === 'dialogue' || res.graph.kind === 'place' ? TEXT_BRANCH[res.graph.kind]! : null;
  if (u.id && u.id !== nodeId && branch) moveNodeText(branch, res.graph.id, nodeId, u.id);
  return res;
}

function moveNodeText(branch: string, graphId: string, from: string, to: string) {
  const loc = readLocalisation();
  let moved = false;
  for (const tree of Object.values(loc)) {
    const sub = (tree[branch] as Record<string, Record<string, unknown>> | undefined)?.[graphId];
    if (sub && from in sub) {
      sub[to] = sub[from];
      delete sub[from];
      moved = true;
    }
  }
  if (moved) writeFileSync(LOCALISATION, JSON.stringify(loc, null, 2) + '\n');
}

export const removeNode = (key: string, nodeId: string) => change(key, (g) => edit.removeNode(g, nodeId));

// from/to are "node.socket" (or "node" when it has one socket on that side) or [node, socket]
type Ref = string | SocketRef;
const sock = (g: Graph, r: Ref, side: 'out' | 'in'): SocketRef => (typeof r === 'string' ? edit.parseSocketRef(g, r, side) : r);

export const connect = (key: string, from: Ref, to: Ref) => change(key, (g) => edit.connect(g, sock(g, from, 'out'), sock(g, to, 'in')));

export const disconnect = (key: string, from: Ref, to?: Ref) =>
  change(key, (g) => edit.disconnect(g, sock(g, from, 'out'), to === undefined ? undefined : sock(g, to, 'in')));

// A node param by dotted path: "choices[2].when", "choices[sure].do", "exits[pfand].on", "prompt"
export function setParam(key: string, nodeId: string, path: string, value: unknown) {
  return change(key, (g) => {
    const n = g.nodes.find((x) => x.id === nodeId);
    if (!n) throw new Error(`${graphKey(g)} has no node '${nodeId}'`);
    edit.setPath(n.params, path, value);
    return n;
  });
}

export function getParam(key: string, nodeId: string, path?: string): unknown {
  const n = getGraph(key).nodes.find((x) => x.id === nodeId);
  if (!n) throw new Error(`no node '${nodeId}'`);
  return path ? edit.getPath(n.params, path) : n.params;
}

// --- text and registry ---------------------------------------------------------------------------------------------

export function getText(key: string, lang = 'en'): unknown {
  return lookup((readLocalisation()[lang] ?? {}) as Record<string, unknown>, key);
}

export function setText(key: string, value: string, lang = 'en') {
  if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(key)) throw new Error(`text keys are lowercase dotted paths, e.g. talk.jule.hello.line`);
  writeText(lang, key, value);
}

// The text keys a graph's nodes use, and what they say now (missing = undefined)
export function textKeys(key: string, lang = 'en'): Record<string, string | undefined> {
  const g = getGraph(key);
  const tree = (readLocalisation()[lang] ?? {}) as Record<string, unknown>;
  const keys: string[] = [];
  if (g.kind === 'mission') keys.push(`missions.${g.id}.title`);
  for (const n of g.nodes) {
    if (n.type === 'dialogue.line') {
      keys.push(`talk.${g.id}.${n.id}.line`);
      for (const c of (n.params.choices as { id: string }[] | undefined) ?? []) keys.push(`talk.${g.id}.${n.id}.${c.id}`);
    }
    if (g.kind === 'mission' && n.type === 'machine.step') keys.push(`missions.${g.id}.${n.id}`);
    if (n.type === 'place.say') keys.push(sayKey(g.id, n.id));
    if (n.type === 'place.interact' && typeof n.params.prompt === 'string') keys.push(n.params.prompt);
    if (n.type === 'place.inspect') {
      keys.push(inspectKey(g.id, n.id, 'title'), inspectKey(g.id, n.id, 'intro'));
      for (const s of (n.params.spots as InspectSpot[] | undefined) ?? []) {
        keys.push(inspectKey(g.id, n.id, `${s.id}.look`), inspectKey(g.id, n.id, `${s.id}.${s.item ? 'take' : 'use'}`));
      }
    }
  }
  return Object.fromEntries(keys.map((k) => [k, lookup(tree, k) as string | undefined]));
}

export function getRegistry(path?: string): unknown {
  const r = readRegistry();
  return path ? edit.getPath(r, path) : r;
}

export function setRegistry(path: string, value: unknown): Registry {
  const r = readRegistry();
  if (!/^(items|npcs|events|constants)\./.test(path)) throw new Error(`registry paths start with items., npcs., events. or constants.`);
  edit.setPath(r, path, value);
  writeRegistry(r);
  return r;
}

// --- validate, simulate, test ----------------------------------------------------------------------------------------

export function validateContent(): { problems: Problem[]; errors: number; warnings: number; graphs: number } {
  const graphs = loadGraphs();
  const pipelines = pipelineValidator(graphs);
  const places = placeValidator(graphs);
  const { problems } = validate({
    graphs,
    registry: readRegistry(),
    localisation: readLocalisation().en as Record<string, unknown> | undefined,
    extra: (g) => [...pipelines(g), ...places(g)],
  });
  const errors = problems.filter((p) => p.severity === 'error').length;
  return { problems, errors, warnings: problems.length - errors, graphs: graphs.length };
}

export const fmtProblem = (p: Problem) => `${p.severity === 'error' ? '✗' : '!'} ${p.graph}${p.node ? `/${p.node}` : ''}${p.field ? ` ${p.field}` : ''}: ${p.message}`;

export function runScenario(s: Scenario, lang = 'en'): SimResult {
  const tree = (readLocalisation()[lang] ?? {}) as Record<string, unknown>;
  return simulate(loadGraphs().filter((g) => g.kind !== 'pipeline'), readRegistry(), s, {
    text: (k) => {
      const v = lookup(tree, k);
      return typeof v === 'string' ? v : undefined;
    },
  });
}

export const TESTS = join(CONTENT, 'tests');

export function listScenarios(): string[] {
  if (!existsSync(TESTS)) return [];
  return readdirSync(TESTS)
    .filter((f) => f.endsWith('.scenario.json'))
    .sort()
    .map((f) => join(TESTS, f));
}

export function readScenario(path: string): Scenario {
  const s = JSON.parse(readFileSync(path, 'utf8')) as Scenario;
  if (!Array.isArray(s.steps)) throw new Error(`${relative(ROOT, path)}: needs "steps": [...]`);
  return s;
}

export function runTests(filter?: string): { file: string; name: string; result: SimResult }[] {
  return listScenarios()
    .filter((f) => !filter || f.includes(filter))
    .map((f) => {
      const s = readScenario(f);
      return { file: relative(ROOT, f), name: s.name ?? f, result: runScenario(s) };
    });
}

// --- node types ------------------------------------------------------------------------------------------------------

export interface NodeTypeInfo {
  type: string;
  kinds: GraphKind[];
  title: string;
  category: string;
  doc: string;
  inputs: NodeTypeDef['inputs'];
  outputs: NodeTypeDef['outputs'];
  dynamicOutputs?: string;
  params: NodeTypeDef['params'];
}

export function nodeTypes(filter?: { kind?: GraphKind; type?: string }): NodeTypeInfo[] {
  return allNodeDefs()
    .filter((d) => (!filter?.kind || d.kinds.includes(filter.kind)) && (!filter?.type || d.type === filter.type || d.type.startsWith(filter.type)))
    .map((d) => {
      const prefix = d.params.find((p) => p.socketPrefix);
      return {
        type: d.type,
        kinds: d.kinds,
        title: d.title,
        category: d.category,
        doc: d.doc,
        inputs: d.inputs,
        outputs: d.outputs,
        ...(d.dynamicOutputs && { dynamicOutputs: prefix ? `one output '${prefix.socketPrefix}:<id>' per ${prefix.name} row` + (d.type === 'dialogue.start' ? `, plus 'else'` : '') : 'depends on params' }),
        params: d.params,
      };
    });
}

// The expression language, for agents writing conditions and effects
export function expressionDocs() {
  return {
    functions: Object.fromEntries(Object.entries(FUNCTIONS).map(([k, f]) => [k, { args: f.args, optional: f.optional, returns: f.ret, doc: f.doc }])),
    variables: VARIABLES,
    messageSizes: SIZES,
    operators: '&& || ! == != < <= > >= + - *; effects are separated by ;',
    examples: { condition: '!has(weed) && money < price(weed)', effects: 'take(weed); pay(const(jule_tip)); set(jule.done); emit(jule.delivered)' },
  };
}

export const isNodeType = (t: string) => !!nodeDef(t);

// --- drafting text ---------------------------------------------------------------------------------------------------

export interface DraftOptions {
  lang?: string;
  instruction?: string;
  provider?: string;
  model?: string;
}

export function draftPrompt(key: string, nodeId: string, opts: DraftOptions = {}) {
  const graph = getGraph(key);
  if (graph.kind !== 'dialogue') throw new Error('drafting works on dialogue graphs');
  const node = graph.nodes.find((n) => n.id === nodeId) as GraphNode | undefined;
  if (!node || node.type !== 'dialogue.line') throw new Error(`'${nodeId}' isn't a dialogue line`);
  const lang = opts.lang ?? 'en';
  const missions = loadGraphs().filter((g) => g.kind === 'mission');
  const text = (readLocalisation()[lang] ?? {}) as Record<string, unknown>;
  return { graph, node, lang, ...buildDraftPrompt({ graph, node, registry: readRegistry(), missions, text, lang, instruction: opts.instruction }) };
}

// Asks the configured text provider (costs a little money); doesn't write anything
export async function draftText(key: string, nodeId: string, opts: DraftOptions = {}): Promise<{ draft: Draft; provider: string; model: string; keys: Record<string, string> }> {
  const { graph, node, system, prompt } = draftPrompt(key, nodeId, opts);
  let provider;
  try {
    provider = opts.provider ? getProvider(opts.provider, 'text') : defaultProvider('text');
  } catch (e) {
    const envs = listProviders('text').flatMap((p) => p.envKeys);
    throw new Error(`${e instanceof Error ? e.message : String(e)}${envs.length ? ` (add ${envs.join(' or ')} to .env.local)` : ''}`);
  }
  const out = await provider.text!({ system, prompt, model: opts.model, json: true, maxTokens: 800, temperature: 0.9 });
  const ids = ((node.params.choices as { id: string }[] | undefined) ?? []).map((c) => c.id);
  const draft = parseDraft(out.text, ids);
  const keys: Record<string, string> = { [`talk.${graph.id}.${node.id}.line`]: draft.line };
  for (const [c, v] of Object.entries(draft.choices)) keys[`talk.${graph.id}.${node.id}.${c}`] = v;
  return { draft, provider: provider.id, model: out.usage.model, keys };
}

export function acceptDraft(keys: Record<string, string>, lang = 'en') {
  for (const [k, v] of Object.entries(keys)) writeText(lang, k, v);
}
