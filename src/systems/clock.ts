import * as Phaser from 'phaser';
import type { Player } from '../objects/Player';
import { NIGHT_MIN } from '../graph/night';
import { openOverlay } from './overlay';
import { playerState } from './state';
import type { TileLevel } from './tilelevel';

// The night runs from 22:00 to 06:00 while you walk around (playerState.time, in minutes). Conversations and close-ups
// pause the scene under them, so time stops there; the train takes its half hour through pass() in its place graph.

const MS_PER_MINUTE = 2000;
const DAWN_MIN = 420; // 05:00: from here the sky gets lighter
const SHOW_SPENT_MS = 8000; // long enough to still be there when you step off the train

let spent = { n: 0, until: 0 };

/** Minutes a graph just took (pass), for the HUD to point out. */
export function notePassed(n: number) {
  spent = { n, until: performance.now() + SHOW_SPENT_MS };
}
export const justPassed = () => (performance.now() < spent.until ? spent.n : 0);

/** How much of the morning has come: 0 until 05:00, 1 at 06:00. */
export const dawn = () => Phaser.Math.Clamp((playerState.time - DAWN_MIN) / (NIGHT_MIN - DAWN_MIN), 0, 1);

/** Every frame of a scene you walk around in. At 06:00 the night is over (scenes/MorningScene.ts). */
export function runClock(scene: Phaser.Scene, player: Player, delta: number) {
  // Talking, dying, or on your way through a door: that isn't time you could have used
  if (player.mode === 'zombie') return;
  if (playerState.time < NIGHT_MIN) playerState.time += Math.min(delta, 100) / MS_PER_MINUTE;
  // The overlay freezes what's under it, so not halfway through a jump or while the scene is still fading in
  else if (player.mode !== 'jump' && player.alpha === 1 && !scene.cameras.main.fadeEffect.isRunning) openOverlay(scene, 'Morning', {});
}

interface Face {
  x: number; // the pixel the hands turn round, in art pixels
  y: number;
  hour: number; // lengths
  minute: number;
}
// Clocks in the tile kits, by block; their faces are drawn without hands (art/scripts/street_plaza.py, ubahn_art.py)
const FACES: Record<string, Face> = {
  normaluhr: { x: 15, y: 15, hour: 5, minute: 8 },
  clock: { x: 8, y: 8, hour: 3, minute: 5 },
};
// The prop on the Späti's wall (spati_art.py)
export const SHOP_CLOCK: Face = { x: 5, y: 5, hour: 2, minute: 3 };
const OVER_PROPS = 4.6;
const PX = 3;
const HAND = 0x121114;
const HUB = 0xd93532;

/** Every clock in a level shows what time it is. */
export function addClocks(scene: Phaser.Scene, level: TileLevel) {
  for (const [name, face] of Object.entries(FACES)) for (const b of level.blocksNamed(name)) addClockHands(scene, b.x, b.y, face, OVER_PROPS);
}

/** The hands on a clock face whose art starts at (left, top). */
export function addClockHands(scene: Phaser.Scene, left: number, top: number, face: Face, depth: number) {
  const g = scene.add.graphics().setPosition(left + face.x * PX, top + face.y * PX).setDepth(depth);
  const hand = (turn: number, length: number) => {
    const a = turn * Math.PI * 2;
    for (let r = 0; r <= length; r += 0.5) g.fillRect(Math.round(Math.sin(a) * r) * PX, -Math.round(Math.cos(a) * r) * PX, PX, PX);
  };
  let shown = -1;
  const draw = () => {
    const minute = Math.floor(Math.min(playerState.time, NIGHT_MIN));
    if (minute === shown) return;
    shown = minute;
    g.clear().fillStyle(HAND);
    hand((minute / 60 + 10) / 12, face.hour); // 22:00 is ten o'clock
    hand((minute % 60) / 60, face.minute);
    g.fillStyle(HUB).fillRect(0, 0, PX, PX);
  };
  draw();
  scene.events.on(Phaser.Scenes.Events.UPDATE, draw);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => scene.events.off(Phaser.Scenes.Events.UPDATE, draw));
}
