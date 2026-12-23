import * as Phaser from 'phaser';
import type { TileLevel } from './tilelevel';

// Works out where a tile level is lit, from the art itself: the kit's glow sheet (art/scripts/glow_art.py) says which
// pixels shine, and their light is spread over the walls and the street around them. Done once per level (it takes a
// few dozen ms) at native resolution, one texel per art pixel.

const NATIVE = 16; // a tile in art pixels
const HALF = 2; // the spreading runs at half resolution; it's a blur, nobody can tell

// Glow classes, the alpha of a glow sheet pixel: must match art/scripts/glow_art.py. `spill` is how much light the
// pixel throws on its surroundings, `keep` how bright it stays itself, `flicker` what the shader does with it.
export const FLICKER = { none: 0, tv: 1, neon: 2, beat: 3 } as const;
const GLOW: Record<number, { spill: number; keep: number; flicker: number }> = {
  255: { spill: 1, keep: 1, flicker: FLICKER.none }, // steady
  224: { spill: 1, keep: 1, flicker: FLICKER.tv },
  192: { spill: 1.2, keep: 1, flicker: FLICKER.neon },
  160: { spill: 7, keep: 1, flicker: FLICKER.none }, // a lamp fitting: small, but it's there to light the place
  128: { spill: 2.5, keep: 1, flicker: FLICKER.beat },
  96: { spill: 0, keep: 1, flicker: FLICKER.none }, // bright itself, throws no light
  64: { spill: 0, keep: 0.45, flicker: FLICKER.none }, // fluorescent paint
};
const CLASSES = Object.keys(GLOW).map(Number);
// A canvas stores premultiplied colour, so a class can come back a step or two off
const classOf = (alpha: number) => CLASSES.find((c) => Math.abs(c - alpha) <= 4) ?? 0;

// How far the light spreads: blur radius in art pixels, and how strong. Near is the bloom around a sign, wide is a
// window lighting the pavement in front of it.
const SPREAD = [
  { sigma: 3, gain: 0.35 },
  { sigma: 9, gain: 1.2 },
  { sigma: 24, gain: 1.6 },
];
// The light texture holds 0..SPILL_MAX in 8 bits
export const SPILL_MAX = 2;

export interface LevelGlow {
  /** Three bands on top of each other, each the size of the level in art pixels: the colours of the pixels that
   *  shine | r how bright they stay, g their flicker (FLICKER / 4), b a phase per window or sign | the spilled light. */
  texture: string;
  /** Spilled light (0..SPILL_MAX per channel) at a world position. */
  at(x: number, y: number): [number, number, number];
}

const cache = new Map<string, LevelGlow>();

function pixels(source: CanvasImageSource, w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

// Three box blurs make a good gaussian and cost the same at any radius. Light that leaves the level is lost.
function blur(src: Float32Array, w: number, h: number, sigma: number) {
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  const pass = (n: number, m: number, step: number, line: number) => {
    for (let i = 0; i < m; i++) {
      const o = i * line;
      let sum = 0;
      for (let k = 0; k < Math.min(r, n); k++) sum += a[o + k * step];
      for (let k = 0; k < n; k++) {
        if (k + r < n) sum += a[o + (k + r) * step];
        b[o + k * step] = sum / (2 * r + 1);
        if (k - r >= 0) sum -= a[o + (k - r) * step];
      }
    }
    [a, b] = [b, a];
  };
  for (let i = 0; i < 3; i++) {
    pass(w, h, 1, w);
    pass(h, w, w, 1);
  }
  return a;
}

export function levelGlow(scene: Phaser.Scene, level: TileLevel): LevelGlow {
  const { key, map, columns } = level;
  const known = cache.get(key);
  if (known && scene.textures.exists(known.texture)) return known;

  const W = map.width * NATIVE;
  const H = map.height * NATIVE;
  const glowImage = scene.textures.get(`${key}_glow`).getSourceImage() as HTMLImageElement;
  const [sw, sh] = [glowImage.width, glowImage.height];
  const glow = pixels(glowImage, sw, sh);
  // The sheet the level is drawn with is 3x; only its transparency matters here
  const art = pixels(scene.textures.get(`${key}_sheet`).getSourceImage() as HTMLImageElement, sw, sh);
  // Tile id -> its place inside its block, so all tiles of one window flicker together
  const inBlock = new Map<number, [number, number]>();
  for (const b of Object.values(level.catalog)) {
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) inBlock.set(b.id + y * columns + x, [x, y]);
  }

  // Stack the layers like the game draws them: what's in front hides the light of what's behind
  const colour = new Uint8Array(W * H * 3);
  const kind = new Uint8Array(W * H);
  const phase = new Uint8Array(W * H);
  for (const layer of level.drawnLayers()) {
    layer.forEachTile((tile) => {
      const id = tile.index - 1; // gid 1 = tile id 0
      if (id < 0) return;
      const [sx, sy] = [(id % columns) * NATIVE, Math.floor(id / columns) * NATIVE];
      const [bx, by] = inBlock.get(id) ?? [0, 0];
      const seed = ((tile.x - bx) * 73 + (tile.y - by) * 151) & 0xff;
      for (let y = 0; y < NATIVE; y++) {
        for (let x = 0; x < NATIVE; x++) {
          const s = ((sy + y) * sw + sx + x) * 4;
          if (!art[s + 3]) continue;
          const d = (tile.y * NATIVE + y) * W + tile.x * NATIVE + x;
          kind[d] = classOf(glow[s + 3]);
          phase[d] = seed;
          for (let c = 0; c < 3; c++) colour[d * 3 + c] = kind[d] ? glow[s + c] : 0;
        }
      }
    });
  }

  const w = Math.ceil(W / HALF);
  const h = Math.ceil(H / HALF);
  const spill = [0, 1, 2].map((c) => {
    const src = new Float32Array(w * h);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = y * W + x;
        if (kind[d]) src[(y >> 1) * w + (x >> 1)] += ((colour[d * 3 + c] / 255) * GLOW[kind[d]].spill) / (HALF * HALF);
      }
    }
    const out = new Float32Array(w * h);
    for (const { sigma, gain } of SPREAD) {
      const far = blur(src, w, h, sigma / HALF);
      for (let i = 0; i < out.length; i++) out[i] += far[i] * gain;
    }
    return out;
  });
  // Between the half-resolution samples
  const sample = (c: number, x: number, y: number) => {
    const fx = Phaser.Math.Clamp(x / HALF - 0.25, 0, w - 1.001);
    const fy = Phaser.Math.Clamp(y / HALF - 0.25, 0, h - 1.001);
    const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
    const [tx, ty] = [fx - x0, fy - y0];
    const i = y0 * w + x0;
    const s = spill[c];
    return (s[i] * (1 - tx) + s[i + 1] * tx) * (1 - ty) + (s[i + w] * (1 - tx) + s[i + w + 1] * tx) * ty;
  };

  const texture = `${key}_nightlight`;
  const canvas = scene.textures.createCanvas(texture, W, H * 3)!;
  const image = new ImageData(W, H * 3);
  const put = (x: number, y: number, r: number, g: number, b: number) => image.data.set([r, g, b, 255], (y * W + x) * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = y * W + x;
      const g = GLOW[kind[d]];
      put(x, y, colour[d * 3], colour[d * 3 + 1], colour[d * 3 + 2]);
      put(x, y + H, g ? g.keep * 255 : 0, g ? g.flicker * 64 : 0, phase[d]);
      const lit = [0, 1, 2].map((c) => (sample(c, x, y) / SPILL_MAX) * 255);
      put(x, y + H * 2, lit[0], lit[1], lit[2]);
    }
  }
  canvas.context.putImageData(image, 0, 0);
  canvas.refresh();

  const scale = map.tileWidth / NATIVE;
  const made: LevelGlow = {
    texture,
    at: (x, y) => [0, 1, 2].map((c) => Math.min(SPILL_MAX, sample(c, x / scale, y / scale))) as [number, number, number],
  };
  cache.set(key, made);
  return made;
}
