import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ROOT } from '../io';
import type { Png } from '../providers';

// Where pipeline results live on disk (docs/content-graphs.md, decision 8):
//   .graph-cache/nodes/<key>/            every computed node output, keyed by hash(type + params + input hashes)
//   .graph-cache/variants/<g>/<n>/<h>/   every provider run (all variants), git-ignored
//   art/generated/<g>/<n>/<h>.png|.txt   the pinned result, committed, with a <h>.json sidecar

export const CACHE = join(ROOT, '.graph-cache');
export const NODE_CACHE = join(CACHE, 'nodes');
export const VARIANTS = join(CACHE, 'variants');
export const GENERATED = join(ROOT, 'art/generated');
export const SCRIPTS = join(ROOT, 'art/scripts');

export function sha(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export const fileHash = (path: string) => sha(readFileSync(path));

// JSON with sorted keys, so params hash the same however they were written
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

// Everything the Python side can depend on: drawing modules, the toolkit and the worker itself
let scriptsMemo: { at: number; hash: string } | undefined;
export function scriptsHash(): string {
  const files = readdirSync(SCRIPTS).filter((f) => f.endsWith('.py')).sort();
  const newest = Math.max(...files.map((f) => statSync(join(SCRIPTS, f)).mtimeMs));
  if (scriptsMemo && scriptsMemo.at === newest) return scriptsMemo.hash;
  const h = createHash('sha256');
  for (const f of files) h.update(f).update(readFileSync(join(SCRIPTS, f)));
  scriptsMemo = { at: newest, hash: h.digest('hex') };
  return scriptsMemo.hash;
}

export const rel = (abs: string) => relative(ROOT, abs).split(sep).join('/');

export function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function pinnedDir(graph: string, node: string) {
  return join(GENERATED, graph, node);
}

export function variantsDir(graph: string, node: string, hash: string) {
  return join(VARIANTS, graph, node, hash);
}

// Width and height from a PNG's IHDR chunk
export function pngSize(data: Buffer): { width: number; height: number } {
  if (data.length < 24 || data.readUInt32BE(12) !== 0x49484452) throw new Error('not a PNG');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

export function readPng(path: string): Png {
  const data = readFileSync(path);
  return { data, ...pngSize(data) };
}

export const exists = existsSync;
