import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Graph, GraphNode } from '../../../src/graph/types';
import { ROOT, graphKey, loadGraphs, writeGraph } from '../io';
import { ensureDir, rel } from './store';

// Levels in the pipelines: a tile level is a source.level (the built layout) and any number of source.sprite_fusion
// imports feeding one pick, whose choice is written to public/assets/tilemaps/<level>.json. `importMap` is what
// `npm run import-map -- <level> <zip>` does: keep the export in the repo, wire it in next to the built layout and
// pick it, so the two stay A/B-able and the map file keeps a single owner.

export const MAPS_DIR = 'art/maps';
export const LEVEL_NODES = ['source.level', 'source.sprite_fusion'];

export const hasLevels = (g: Graph) => g.kind === 'pipeline' && g.nodes.some((n) => LEVEL_NODES.includes(n.type));

export interface ImportResult {
  graph: string;
  zip: string; // repo-relative copy under art/maps/
  node: string; // the source.sprite_fusion node
  pick: string;
  picked: number;
  added: string[]; // nodes this import created
}

function uniqueId(g: Graph, base: string): string {
  let id = base;
  for (let i = 2; g.nodes.some((n) => n.id === id); i++) id = `${base}_${i}`;
  return id;
}

const into = (g: Graph, node: string, socket: string) => g.edges.filter((e) => e.to[0] === node && e.to[1] === socket);

export function importMap(level: string, zipPath: string): ImportResult {
  if (!/^[a-z0-9_]+$/.test(level)) throw new Error(`level names are lowercase file stems, e.g. street (got '${level}')`);
  const src = resolve(process.env.INIT_CWD ?? process.cwd(), zipPath); // npm runs scripts from the repo root
  if (!existsSync(src)) throw new Error(`no file at ${zipPath}`);
  if (!src.endsWith('.zip')) throw new Error('import the map.zip Sprite Fusion exports (File → Export → Phaser or JSON)');

  const target = `public/assets/tilemaps/${level}.json`;
  let g: Graph | undefined;
  let out: GraphNode | undefined;
  for (const x of loadGraphs()) {
    if (x.kind !== 'pipeline') continue;
    out = x.nodes.find((n) => n.type === 'out.data' && rel(resolve(ROOT, String(n.params.path ?? ''))) === target);
    if (out) {
      g = x;
      break;
    }
  }
  if (!g || !out) throw new Error(`no pipeline writes ${target}; tile levels are street, fhain, ubahn, ubahn_fhain (npm run graph -- list pipeline)`);
  const added: string[] = [];
  const node = (id: string) => g!.nodes.find((n) => n.id === id)!;

  // The pick in front of the map file (put one in if the level is wired straight to it)
  const feed = into(g, out.id, 'text')[0];
  if (!feed) throw new Error(`${graphKey(g)}/${out.id} has nothing connected`);
  let pick = node(feed.from[0]);
  if (pick.type !== 'pick') {
    const id = uniqueId(g, `${level}_layout`);
    g.nodes.push({ id, type: 'pick', pos: [out.pos[0] - 284, out.pos[1]], params: { picked: 0 } });
    g.edges = g.edges.filter((e) => e !== feed);
    g.edges.push({ from: feed.from, to: [id, 'variants'] }, { from: [id, 'image'], to: [out.id, 'text'] });
    pick = node(id);
    added.push(id);
  }

  // The kit the level is built from: an import must be matched against the same tiles
  const candidates = into(g, pick.id, 'variants');
  const built = candidates.map((e) => node(e.from[0])).find((n) => LEVEL_NODES.includes(n.type) && into(g!, n.id, 'catalog').length);
  if (!built) throw new Error(`${target} isn't a tile level (no tile kit catalog is wired into it), so a Sprite Fusion map can't replace it`);
  const kit = into(g, built.id, 'kit')[0];
  const catalog = into(g, built.id, 'catalog')[0];

  const zip = `${MAPS_DIR}/${level}.zip`;
  const dst = resolve(ROOT, zip);
  ensureDir(resolve(ROOT, MAPS_DIR));
  if (src !== dst) copyFileSync(src, dst);

  let imp = candidates.map((e) => node(e.from[0])).find((n) => n.type === 'source.sprite_fusion' && rel(resolve(ROOT, String(n.params.path ?? ''))) === zip);
  if (!imp) {
    const id = uniqueId(g, `${level}_import`);
    g.nodes.push({ id, type: 'source.sprite_fusion', pos: [built.pos[0], built.pos[1] - 300], params: { path: zip, name: level } });
    g.edges.push({ from: kit.from, to: [id, 'kit'] }, { from: catalog.from, to: [id, 'catalog'] }, { from: [id, 'map'], to: [pick.id, 'variants'] });
    imp = node(id);
    added.push(id);
  }
  const picked = into(g, pick.id, 'variants').findIndex((e) => e.from[0] === imp!.id);
  pick.params.picked = picked;
  writeGraph(g);
  return { graph: graphKey(g), zip, node: imp.id, pick: pick.id, picked, added };
}
