import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BLOCK_PREFIX, markerTarget, zoneTarget } from '../../src/graph/places';
import type { Graph, PlaceInspectParams, PlaceInteractParams } from '../../src/graph/types';
import type { Problem } from '../../src/graph/validate';
import { ROOT } from './io';

// Checks place graphs against the levels they run in (docs/content-graphs.md, "Places"): every interactable a level
// exposes should have a place.interact, every place.interact should target something a level has, and close-up
// hotspots should sit inside their art. A place lists its levels in meta.maps (names under public/assets/tilemaps/).
// Uses the same marker/zone naming as the scenes (src/graph/places.ts), so the check can't drift from the game.

const TILEMAPS = join(ROOT, 'public/assets/tilemaps');
const INSPECT = join(ROOT, 'public/assets/inspect');

interface Exposed {
  targets: Map<string, string>; // target -> what exposes it, for messages
  blocks: Set<string>; // every tile block placed in the level
}

interface TiledLayer {
  name: string;
  type: string;
  data?: number[];
  objects?: { name?: string; properties?: { name: string; value: unknown }[] | Record<string, unknown> }[];
}

function prop(o: NonNullable<TiledLayer['objects']>[number], name: string): unknown {
  const p = o.properties;
  if (Array.isArray(p)) return p.find((x) => x.name === name)?.value;
  return p?.[name];
}

function readLevel(map: string, talkers: string[]): Exposed | null {
  const path = join(TILEMAPS, `${map}.json`);
  if (!existsSync(path)) return null;
  const level = JSON.parse(readFileSync(path, 'utf8')) as { layers: TiledLayer[] };
  const out: Exposed = { targets: new Map(), blocks: new Set() };
  // Interiors: interaction zones in the object layer
  for (const l of level.layers) {
    for (const o of l.objects ?? []) {
      if (prop(o, 'type') !== 'interact') continue;
      const t = zoneTarget(String(prop(o, 'id') ?? ''));
      if (t) out.targets.set(t, `zone '${t}' in ${map}.json`);
    }
  }
  // Tile levels: marker tiles and placed blocks, named by the level's catalog
  const catPath = join(TILEMAPS, `${map}_catalog.json`);
  if (existsSync(catPath)) {
    const blocks = (JSON.parse(readFileSync(catPath, 'utf8')) as { blocks: Record<string, { id: number }> }).blocks;
    const byId = new Map(Object.entries(blocks).map(([name, b]) => [b.id, name]));
    for (const l of level.layers) {
      for (const gid of l.data ?? []) {
        const name = gid ? byId.get(gid - 1) : undefined; // gid 1 = tile id 0
        if (!name) continue;
        if (name.startsWith('marker_')) {
          const t = markerTarget(name.slice(7), talkers);
          if (t) out.targets.set(t, `marker_${name.slice(7)} in ${map}.json`);
        } else out.blocks.add(name);
      }
    }
  }
  return out;
}

// Width and height from a PNG's IHDR, without decoding it
function pngSize(path: string): { w: number; h: number } | null {
  if (!existsSync(path)) return null;
  const b = readFileSync(path);
  if (b.length < 24 || b.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

const ART_SCALE = 3; // close-up art ships at 3x, hotspots are in native pixels

export function placeValidator(graphs: Graph[]): (g: Graph) => Problem[] {
  const talkers = graphs.filter((g) => g.kind === 'dialogue').map((g) => g.id);
  return (g) => {
    if (g.kind !== 'place') return [];
    const gid = `place:${g.id}`;
    const problems: Problem[] = [];
    const warn = (message: string, node?: string, field?: string, severity: Problem['severity'] = 'warning') =>
      problems.push({ graph: gid, node, field, message, severity });

    const maps = Array.isArray(g.meta?.maps) ? (g.meta.maps as string[]) : [];
    if (!Array.isArray(g.meta?.maps)) warn(`no meta.maps (levels under public/assets/tilemaps/, [] for a scene without one), so its interactables aren't cross-checked`);
    const levels: Exposed[] = [];
    for (const m of maps) {
      const level = readLevel(m, talkers);
      if (level) levels.push(level);
      else warn(`meta.maps: no level public/assets/tilemaps/${m}.json`);
    }

    const interacts = g.nodes.filter((n) => n.type === 'place.interact');
    const handled = new Set(interacts.map((n) => (n.params as PlaceInteractParams).target).filter(Boolean));
    if (levels.length) {
      for (const n of interacts) {
        const t = (n.params as PlaceInteractParams).target;
        if (!t) continue;
        const found = t.startsWith(BLOCK_PREFIX)
          ? levels.some((l) => l.blocks.has(t.slice(BLOCK_PREFIX.length)))
          : levels.some((l) => l.targets.has(t));
        if (!found) warn(`target '${t}' isn't in ${maps.map((m) => `${m}.json`).join(' or ')}`, n.id, 'target');
      }
      const exposed = new Map<string, string>();
      for (const l of levels) for (const [t, where] of l.targets) if (!exposed.has(t)) exposed.set(t, where);
      for (const [t, where] of exposed) if (!handled.has(t)) warn(`${where} has no place.interact (target '${t}')`);
    }

    for (const n of g.nodes.filter((x) => x.type === 'place.inspect')) {
      const p = n.params as PlaceInspectParams;
      if (!p.art) continue;
      const size = pngSize(join(INSPECT, `${p.art}.png`));
      if (!size) {
        warn(`no art public/assets/inspect/${p.art}.png`, n.id, 'art', 'error');
        continue;
      }
      const W = size.w / ART_SCALE;
      const H = size.h / ART_SCALE;
      (p.spots ?? []).forEach((s, i) => {
        if (s.x + s.w > W || s.y + s.h > H) warn(`spot '${s.id}' goes outside the ${W}x${H} art`, n.id, `spots[${i}]`);
        if (s.item && !existsSync(join(INSPECT, `${p.art}_${s.item}.png`))) warn(`no item sprite public/assets/inspect/${p.art}_${s.item}.png`, n.id, `spots[${i}].item`, 'error');
      });
    }
    return problems;
  };
}
