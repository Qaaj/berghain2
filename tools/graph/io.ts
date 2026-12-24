import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Graph, GraphKind, Registry } from '../../src/graph/types';

// Reading and writing content graphs on disk. The one place that knows where files live, used by the Vite editor
// plugin, the CLI, the MCP server and the pipeline evaluator. Writes are formatted the same way every time so an
// editor save, an agent's edit and a hand edit all produce small diffs.

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CONTENT = join(ROOT, 'content');
export const LOCALISATION = join(ROOT, 'public/assets/localisation/data.json');

const DIRS: Record<GraphKind, string> = { story: 'story', mission: 'missions', dialogue: 'dialogue', place: 'places', pipeline: 'pipelines' };

// Where a graph's text lives in localisation, under its id (talk.<npc>.*, missions.<id>.*, place.<id>.*)
export const TEXT_BRANCH: Partial<Record<GraphKind, string>> = { dialogue: 'talk', mission: 'missions', story: 'missions', place: 'place' };

export function graphPath(kind: GraphKind, id: string) {
  return join(CONTENT, DIRS[kind], `${id}.graph.json`);
}

// "<kind>:<id>" <-> path, the key every tool uses for a graph
export function graphKey(g: Pick<Graph, 'kind' | 'id'>) {
  return `${g.kind}:${g.id}`;
}

export function parseKey(key: string): { kind: GraphKind; id: string } {
  const [kind, id] = key.split(':');
  if (!(kind in DIRS) || !id) throw new Error(`bad graph key '${key}', expected <story|mission|dialogue|place|pipeline>:<id>`);
  return { kind: kind as GraphKind, id };
}

export function listGraphFiles(): string[] {
  const out: string[] = [];
  for (const dir of Object.values(DIRS)) {
    const abs = join(CONTENT, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs).sort()) if (f.endsWith('.graph.json')) out.push(join(abs, f));
  }
  return out;
}

export function readGraphFile(path: string): Graph {
  const g = JSON.parse(readFileSync(path, 'utf8')) as Graph;
  const expected = graphPath(g.kind, g.id);
  if (resolve(path) !== expected) throw new Error(`${relative(ROOT, path)}: id/kind say it belongs at ${relative(ROOT, expected)}`);
  return g;
}

export function loadGraphs(): Graph[] {
  return listGraphFiles().map(readGraphFile);
}

export function readGraph(key: string): Graph {
  const { kind, id } = parseKey(key);
  return readGraphFile(graphPath(kind, id));
}

export function formatGraph(g: Graph): string {
  // Fixed key order so diffs stay small no matter who wrote the file
  const ordered: Graph = {
    version: 1,
    id: g.id,
    kind: g.kind,
    ...(g.title !== undefined && { title: g.title }),
    ...(g.notes !== undefined && { notes: g.notes }),
    ...(g.meta !== undefined && { meta: g.meta }),
    nodes: g.nodes.map((n) => ({ id: n.id, type: n.type, pos: [Math.round(n.pos[0]), Math.round(n.pos[1])], params: n.params })),
    edges: g.edges.map((e) => ({ from: e.from, to: e.to })),
  };
  return JSON.stringify(ordered, null, 2) + '\n';
}

export function writeGraph(g: Graph) {
  const path = graphPath(g.kind, g.id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, formatGraph(g));
  return path;
}

export function readRegistry(): Registry {
  return JSON.parse(readFileSync(join(CONTENT, 'registry.json'), 'utf8')) as Registry;
}

export function writeRegistry(r: Registry) {
  writeFileSync(join(CONTENT, 'registry.json'), JSON.stringify(r, null, 2) + '\n');
}

export type Localisation = Record<string, Record<string, unknown>>; // language -> tree

export function readLocalisation(): Localisation {
  return JSON.parse(readFileSync(LOCALISATION, 'utf8')) as Localisation;
}

// Set one dotted key in one language, creating the path; keeps the file's existing formatting (2-space JSON)
export function writeText(lang: string, key: string, value: string) {
  const loc = readLocalisation();
  let cur = (loc[lang] ??= {}) as Record<string, unknown>;
  const parts = key.split('.');
  for (const p of parts.slice(0, -1)) {
    if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
  writeFileSync(LOCALISATION, JSON.stringify(loc, null, 2) + '\n');
}
