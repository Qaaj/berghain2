import * as Phaser from 'phaser';
import type { Street } from '.';
import type { LightSource } from '../nightlight';

const PX = 3;
const BEHIND_BALCONY = 1.5; // over the walls, under what hangs on them
// Where the spit is in the shop_doener block, in art pixels (paint_doener in art/scripts/street_shops.py)
const SPIT = { x: 16, y: 26 };
// How a dark window can light up, and the light that gives
const LIT = [
  { block: 'window_lit', color: 0xf2b860 },
  { block: 'window_lit', color: 0xf2b860 },
  { block: 'window_curtain', color: 0xe09a5a },
  { block: 'window_tv', color: 0x6fa0e0 },
];
const ON_S = [18, 60];
const OFF_S = [25, 110];
// What somebody behind a window does: frames of the sheet, how long each shows (s), and how often it repeats
const SCENES = [
  { frames: [0, 1, 2, 3, 4, 5, 6], s: 0.17, times: [1, 1] },
  { frames: [6, 5, 4, 3, 2, 1, 0], s: 0.17, times: [1, 1] },
  { frames: [7, 8], s: 60 / 132, times: [8, 16] },
  { frames: [9, 9, 9, 9, 10], s: 0.8, times: [2, 4] },
];

const between = ([a, b]: number[]) => Phaser.Math.FloatBetween(a, b);

interface Window {
  x: number;
  y: number;
  tx: number;
  ty: number;
  on: (typeof LIT)[number] | null;
  left: number; // s until the switch is used again
  light: LightSource;
}

interface Resident {
  sprite: Phaser.GameObjects.Sprite;
  frames: number[];
  s: number;
  t: number;
  window: Window | null; // the switchable window they're at, if it is one
}

// The houses: windows that go on and off, people moving behind the lit ones, steam from the grates, the Döner spit.
export class Facades {
  private windows: Window[];
  private always: { x: number; y: number }[]; // windows that are lit in the level itself
  private residents: Resident[] = [];
  private spits: Phaser.GameObjects.Sprite[];
  private t = 0;
  private next = 1;

  constructor(private street: Street) {
    const { scene, level, night } = street;
    // Before any of them is switched on
    this.always = level.blocksNamed('window_lit');
    this.windows = level.blocksNamed('window_dark').map(({ x, y, w, h, tx, ty }) => {
      const light = { x: x + w / 2, y: y + h / 2, radius: 170, color: 0, strength: 0 };
      night?.add(light);
      return { x, y, tx, ty, on: null, left: between(OFF_S) * Math.random(), light };
    });
    for (const w of this.windows) if (Math.random() < 0.3) this.toggle(w);

    this.spits = level.blocksNamed('shop_doener').map(({ x, y }) =>
      scene.add.sprite(x + SPIT.x * PX, y + SPIT.y * PX, 'street_doener_spit').setOrigin(0, 0).setDepth(BEHIND_BALCONY),
    );
    this.makeSteam([...level.blocksNamed('grate_top'), ...level.blocksNamed('manhole_top')]);
  }

  update(dt: number) {
    this.t += dt;
    for (const w of this.windows) if ((w.left -= dt) <= 0) this.toggle(w);
    for (const s of this.spits) s.setFrame(Math.floor(this.t * 5) % 4);

    this.next -= dt;
    if (this.next <= 0) {
      this.next = between([3, 8]);
      if (this.residents.length < 3) this.appear();
    }
    this.residents = this.residents.filter((r) => {
      r.t += dt;
      const i = Math.floor(r.t / r.s);
      if (i >= r.frames.length || (r.window && !r.window.on)) {
        r.sprite.destroy();
        return false;
      }
      r.sprite.setFrame(r.frames[i]);
      return true;
    });
  }

  private toggle(w: Window) {
    const from = w.on?.block ?? 'window_dark';
    w.on = w.on ? null : Phaser.Utils.Array.GetRandom(LIT);
    this.street.level.swapBlock(w.tx, w.ty, from, w.on?.block ?? 'window_dark');
    w.left = between(w.on ? ON_S : OFF_S);
    // The level's glow was worked out with this window dark, so its light is a lamp of its own
    w.light.color = w.on?.color ?? 0;
    w.light.strength = w.on ? 0.85 : 0;
  }

  private appear() {
    const cam = this.street.scene.cameras.main;
    const spots = [
      ...this.always.map(({ x, y }) => ({ x, y, window: null })),
      ...this.windows.filter((w) => w.on?.block === 'window_lit').map((w) => ({ x: w.x, y: w.y, window: w })),
    ].filter(({ x, y }) => x > cam.scrollX - 96 && x < cam.scrollX + cam.width && !this.residents.some((r) => r.sprite.x === x && r.sprite.y === y));
    if (!spots.length) return;
    const { x, y, window } = Phaser.Utils.Array.GetRandom(spots);
    const scene = Phaser.Utils.Array.GetRandom(SCENES);
    const times = Phaser.Math.Between(scene.times[0], scene.times[1]);
    const frames = Array.from({ length: times }, () => scene.frames).flat();
    const sprite = this.street.scene.add.sprite(x, y, 'street_window_people', frames[0]).setOrigin(0, 0).setDepth(BEHIND_BALCONY);
    this.residents.push({ sprite, frames, s: scene.s, t: 0, window });
  }

  private makeSteam(grates: { x: number; y: number; w: number }[]) {
    const { scene, weather } = this.street;
    // Puffs of a few art pixels, too small for the art pipeline (like the weather's)
    if (!scene.textures.exists('street_steam')) {
      const g = scene.make.graphics({}, false);
      const px = (x: number, y: number, w: number, h: number) => g.fillStyle(0xdcd6c6).fillRect(x * PX, y * PX, w * PX, h * PX);
      px(1, 0, 2, 4); px(0, 1, 4, 2);
      px(6, 0, 4, 6); px(5, 1, 6, 4);
      px(14, 0, 4, 8); px(12, 2, 8, 4); px(13, 1, 6, 6);
      g.generateTexture('street_steam', 20 * PX, 8 * PX);
      g.destroy();
      const t = scene.textures.get('street_steam');
      for (const [i, x, w, h] of [[0, 0, 4, 4], [1, 5, 6, 6], [2, 12, 8, 8]]) t.add(`${i}`, 0, x * PX, 0, w * PX, h * PX);
    }
    for (const { x, y, w } of grates) {
      scene.add
        .particles(x + w / 2, y + 6, 'street_steam', {
          frame: ['0', '1', '1', '2'],
          x: { min: -12, max: 12 },
          speedY: { min: -62, max: -34 },
          speedX: { onEmit: () => weather.wind * 0.5 + Phaser.Math.Between(-6, 6) },
          alpha: { onEmit: () => 0, onUpdate: (_p, _k, t) => 0.26 * Math.sin(Math.PI * Math.min(1, t * 1.05)) },
          lifespan: { min: 1800, max: 3200 },
          frequency: 190,
          advance: 3000,
        })
        .setDepth(12);
    }
  }
}
