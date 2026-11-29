import * as Phaser from 'phaser';
import type { PlaceStep } from '../graph/types';
import { flow } from './content';
import { openOverlay } from './overlay';

// Close-up views: what you see when you look into a container, open a drawer or read a pole full of flyers. Each one
// is a place.inspect node in a place graph (content/places/, docs/content-graphs.md): a background drawn by
// art/scripts/inspect_art.py plus hotspots in its native pixels, with text under place.<place>.<node>. A hotspot
// with an item is taken into the inventory and remembered per placement in playerState.looted, so every container
// on the street keeps its own contents. The overlay itself is scenes/InspectScene.ts.

export function preloadInspectArt(scene: Phaser.Scene) {
  for (const name of flow.inspectArt()) scene.load.image(`inspect_${name}`, `inspect/${name}.png`);
}

export interface InspectData {
  place: string;
  node: string;
  art: string;
  loot: string; // which copy of the object, e.g. "street:bin_black_full@30,11"
  here: string[];
}

// Opens a place script's close-up over the calling scene, which pauses until it's closed
export function openInspect(scene: Phaser.Scene, step: Extract<PlaceStep, { kind: 'inspect' }>, loot: string, here: string[]) {
  const data: InspectData = { place: step.place, node: step.node, art: step.art, loot, here };
  openOverlay(scene, 'Inspect', data);
}
