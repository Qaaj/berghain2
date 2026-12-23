import * as Phaser from 'phaser';
import { Depth } from '../config';
import { levelGlow, SPILL_MAX, type LevelGlow } from './levelglow';
import type { TileLevel } from './tilelevel';

// Night lighting. Everything below Depth.LIGHT is drawn as usual, captured into a texture, and drawn again by one
// shader that dims it to the ambient light and brightens it where there's a lamp, a lit window or a neon sign; the
// HUD, prompts and bubbles are above that and stay as they are. A tile level lights itself (levelglow.ts); what moves
// or flickers (street lamps, fire, the train) is a LightSource. The ground mirrors all of it when it's wet.
// Needs WebGL: without it NightLight.create returns null and the game looks like it's evenly lit.

export type Rgb = [number, number, number];

export interface LightSource {
  x: number;
  y: number;
  radius: number;
  color: number; // 0xrrggbb
  strength: number;
  /** Shines down in a cone on top of its glow, like a street lamp. */
  cone?: boolean;
  /** 'breathe' swells a little, 'fire' is restless, 'beat' follows the kick drum. */
  flicker?: 'breathe' | 'fire' | 'beat';
}

export interface NightOptions {
  /** Light that is everywhere, per channel; 1 shows the art as it was drawn. */
  ambient: Rgb;
  /** How much of the light hangs in the air as a haze. */
  haze?: number;
  /** The ground mirrors what's above it even when dry (a polished platform). */
  shine?: number;
  /** A level that lights itself, and whose ground mirrors. */
  level?: TileLevel;
}

const MAX_LIGHTS = 20; // in view at once
const MAX_DRY = 8;
export const BPM = 132;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define LIGHTS ${MAX_LIGHTS}
#define DRY ${MAX_DRY}
#define PX 3.0

uniform sampler2D uScene;   // the world as drawn
uniform sampler2D uSky;     // only what's behind the level: that isn't lit, it's far away
uniform sampler2D uGlow;    // see LevelGlow.texture
uniform vec2 uSize;         // of the view
uniform vec2 uView;         // world position of its top-left corner
uniform vec2 uLevel;        // size of the level in world pixels, 0 when there is none
uniform float uHasSky;
uniform vec3 uAmbient;
uniform vec3 uSkyLight;
uniform float uHaze;
uniform float uTime;
uniform float uGround;      // where the ground starts, in world pixels
uniform float uWet;
uniform float uShine;
uniform float uRain;
uniform vec4 uLight[LIGHTS];      // x, y, radius, 1 for a cone
uniform vec3 uLightColour[LIGHTS];
uniform vec4 uDry[DRY];           // left, top, right, bottom

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }

// Screen positions here count down from the top-left; textures count up from the bottom
vec3 screenTexel(sampler2D tex, vec2 s) { return texture2D(tex, vec2(s.x, uSize.y - s.y) / uSize).rgb; }

vec3 glowTexel(vec2 w, float band) {
  vec2 size = uLevel / PX;
  vec2 t = floor(w / PX) + 0.5;
  if (uLevel.x < 1.0 || t.x < 0.0 || t.y < 0.0 || t.x > size.x || t.y > size.y) return vec3(0.0);
  return texture2D(uGlow, vec2(t.x / size.x, 1.0 - (t.y + band * size.y) / (3.0 * size.y))).rgb;
}

// Light arriving at a world position, on top of the ambient
vec3 lightAt(vec2 w) {
  vec3 sum = glowTexel(w, 2.0) * ${SPILL_MAX.toFixed(1)};
  for (int i = 0; i < LIGHTS; i++) {
    vec4 l = uLight[i];
    if (l.z <= 0.0) continue;
    vec2 d = w - l.xy;
    float near = max(0.0, 1.0 - length(d) / l.z);
    float k = near * near;
    if (l.w > 0.5 && d.y > 0.0) k += 0.75 * max(0.0, 1.0 - abs(d.x) / (18.0 + d.y * 0.62)) * clamp(1.15 - d.y / 300.0, 0.0, 1.0);
    sum += uLightColour[i] * k;
  }
  // Steps with an ordered dither, on the art's own pixels, so light reads as part of the drawing
  float b = bayer4(floor(w / PX));
  return floor(sum * 40.0 + b) / 40.0;
}

float flicker(float kind, float phase) {
  if (kind < 0.5) return 1.0;
  if (kind < 1.5) return 0.62 + 0.5 * noise(vec2(uTime * 5.0 + phase * 97.0, phase * 31.0));                        // tv
  if (kind < 2.5) {                                                                                                 // loose neon
    float bad = step(0.8, hash(vec2(floor(uTime / 2.5), phase + 0.13)));
    return 1.0 - bad * 0.7 * step(0.55, hash(vec2(floor(uTime * 15.0), phase + 0.71)));
  }
  return 1.0 + 1.9 * exp(-5.0 * fract(uTime * ${(BPM / 60).toFixed(3)}));                                           // kick drum
}

vec3 lit(vec2 s) {
  vec2 w = s + uView;
  vec2 p = (floor(w / PX) + 0.5) * PX;
  vec3 c = screenTexel(uScene, s);
  vec3 light = lightAt(p);
  // Levels off softly: right in front of a shop window people get bright, not bleached
  vec3 t = uAmbient + light;
  vec3 col = c * mix(t, 1.32 - 0.42 * exp(-(t - 0.9) / 0.42), step(0.9, t));

  if (uHasSky > 0.5) {
    vec3 d = abs(c - screenTexel(uSky, s));
    if (max(d.r, max(d.g, d.b)) < 0.004) col = c * uSkyLight;
  }

  // A pixel that shines still has the colour the level was drawn with; otherwise someone is standing in front of it
  vec3 shine = glowTexel(w, 0.0);
  vec3 off = abs(c - shine);
  if (max(shine.r, max(shine.g, shine.b)) > 0.02 && max(off.r, max(off.g, off.b)) < 0.03) {
    vec3 how = glowTexel(w, 1.0);
    col = mix(col, c * 1.12 * flicker(floor(how.g * 4.0 + 0.5), how.b), how.r);
  }
  // Nothing hangs in the black around a room
  return col + min(light, vec3(0.7)) * uHaze * step(0.004, max(c.r, max(c.g, c.b)));
}

// Something stands in front of the ground here
bool covered(vec2 w) {
  for (int i = 0; i < DRY; i++) {
    vec4 r = uDry[i];
    if (w.x >= r.x && w.y >= r.y && w.x < r.z && w.y < r.w) return true;
  }
  return false;
}

void main() {
  vec2 s = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  vec2 w = s + uView;
  vec3 col = lit(s);

  float d = floor((w.y - uGround) / PX) * PX;
  if (d >= 0.0 && !covered(w)) {
    vec2 cell = floor(w / PX);
    // Wet all over, with deeper puddles that mirror more and stay longer
    float puddle = smoothstep(0.75 - 0.5 * uWet, 0.95 - 0.45 * uWet, noise(cell * vec2(0.022, 0.11)));
    float k = max(uShine, uWet * 0.34 + min(1.0, uWet * 2.0) * 0.36 * puddle);
    if (k > 0.01) {
      float wave = floor(sin(cell.y * 1.9 + uTime * 1.3) * (0.6 + 0.9 * uWet) + 0.5) * PX;
      vec2 m = vec2(clamp(s.x + wave, 0.5, uSize.x - 0.5), uGround - uView.y - 5.0 - d * 2.3);
      float fade = 1.0 - 0.55 * d / 96.0;
      col = col * (1.0 - 0.4 * k) + lit(m) * k * fade;
      // Drops hitting the water
      col += vec3(0.20, 0.23, 0.28) * uRain * step(0.996, hash(cell + floor(uTime * 9.0) * 17.0));
    }
  }

  vec2 v = (s - uSize * vec2(0.5, 0.58)) / (uSize * 0.5);
  col *= 1.0 - 0.26 * min(1.0, dot(v * v, vec2(0.62, 0.5)));
  gl_FragColor = vec4(col, 1.0);
}
`;

const rgb = (color: number): Rgb => [((color >> 16) & 0xff) / 255, ((color >> 8) & 0xff) / 255, (color & 0xff) / 255];

// How much brighter characters are than what's behind them
const LIFT = 0.35;

// The part of a spritesheet that catches light from one side, to be added on top of it: the outermost pixels on that
// side and the top of heads and shoulders, a lighter shade of their own colour. Made once per sheet, same frames.
function litSide(scene: Phaser.Scene, key: string, side: 'left' | 'right'): string {
  const made = `${key}_lit_${side}`;
  if (scene.textures.exists(made)) return made;
  const P = 3; // screen pixels per art pixel
  const sheet = scene.textures.get(key);
  const image = sheet.getSourceImage() as HTMLImageElement;
  const out = scene.textures.createCanvas(made, image.width, image.height)!;
  const ctx = out.context;
  ctx.drawImage(image, 0, 0);
  const from = ctx.getImageData(0, 0, image.width, image.height).data;
  ctx.clearRect(0, 0, image.width, image.height);
  const step = side === 'left' ? -1 : 1;
  for (const frame of Object.values(sheet.frames as Record<string, Phaser.Textures.Frame>)) {
    if (frame.name === '__BASE' && sheet.frameTotal > 1) continue;
    const { cutX, cutY, cutWidth, cutHeight } = frame;
    if (frame.name !== '__BASE') out.add(frame.name, 0, cutX, cutY, cutWidth, cutHeight);
    const [cols, rows] = [Math.floor(cutWidth / P), Math.floor(cutHeight / P)];
    const at = (x: number, y: number) => ((cutY + y * P + 1) * image.width + cutX + x * P + 1) * 4;
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows && from[at(x, y) + 3] > 127;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (!solid(x, y)) continue;
        // Open air on that side, not just the gap between two legs
        const edge = (n: number) => [1, 2, 3, 4].every((i) => !solid(x + step * (n + i), y));
        const k = edge(0) ? 1 : edge(1) ? 0.35 : !solid(x, y - 1) && !solid(x, y - 3) ? 0.45 : 0;
        if (!k) continue;
        const c = [0, 1, 2].map((i) => Math.round((from[at(x, y) + i] * 0.55 + 26) * k));
        ctx.fillStyle = `rgb(${c.join()})`;
        ctx.fillRect(cutX + x * P, cutY + y * P, P, P);
      }
    }
  }
  out.refresh();
  return made;
}

export class NightLight {
  ambient: Rgb;
  /** Brightness of the sky and the skyline, which no lamp reaches. */
  skyLight: Rgb = [1, 1, 1];
  haze: number;
  /** 0 dry .. 1 soaked. */
  wet = 0;
  /** How hard it's raining, 0..1. */
  rain = 0;
  /** Lightning: 0..1, added to everything at once. */
  flash = 0;
  readonly lights: LightSource[] = [];
  /** Things in front of the ground (cars), world pixels: the wet street doesn't mirror over them. */
  readonly dry: { x: number; y: number; w: number; h: number }[] = [];
  private readonly glow: LevelGlow | null;
  private readonly characters: { sprite: Phaser.GameObjects.Sprite; lift: Phaser.GameObjects.Sprite; left: Phaser.GameObjects.Sprite; right: Phaser.GameObjects.Sprite }[] = [];
  private readonly positions = new Float32Array(MAX_LIGHTS * 4);
  private readonly colours = new Float32Array(MAX_LIGHTS * 3);
  private readonly covers = new Float32Array(MAX_DRY * 4);
  private hero: { sprite: Phaser.GameObjects.Sprite; light: LightSource } | null = null;
  private time = Math.random() * 1000; // s

  static create(scene: Phaser.Scene, options: NightOptions): NightLight | null {
    return scene.game.renderer.type === Phaser.WEBGL ? new NightLight(scene, options) : null;
  }

  private constructor(
    private scene: Phaser.Scene,
    options: NightOptions,
  ) {
    const { width: W, height: H } = scene.scale;
    const { level } = options;
    const cam = scene.cameras.main;
    this.ambient = options.ambient;
    this.haze = options.haze ?? 0.1;
    this.glow = level ? levelGlow(scene, level) : null;
    const ground = level ? Math.min(...level.groundLine()) : 1e6;

    // Texture keys are global, scenes come and go: each visit gets its own captures and takes them along
    const id = `night_${scene.scene.key}_${Phaser.Utils.String.UUID()}`;
    cam.setForceComposite(true); // the view has to be a texture for a CaptureFrame to read it
    const captures = [scene.add.captureFrame(`${id}_world`).setDepth(Depth.LIGHT)];
    if (level?.hasSky) captures.push(scene.add.captureFrame(`${id}_sky`).setDepth(Depth.SKY + 0.5));
    const none = '__WHITE'; // Phaser's own 4x4 texture, for the samplers a room doesn't use

    // A margin around the view, so a camera shake doesn't bare the edges; the shader works in screen positions
    const margin = 40;
    scene.add
      .shader(
        {
          name: 'NightLight',
          fragmentSource: FRAGMENT,
          initialUniforms: { uScene: 0, uSky: 1, uGlow: 2 },
          setupUniforms: (set: (name: string, value: number | number[] | Float32Array) => void) => {
            // Where the camera really looks: scroll and shake, on whole pixels like the sprites
            const m = cam.getViewMatrix(true);
            const view = [-Math.round(m.tx), -Math.round(m.ty)];
            this.pickLights(view[0], view[1], W, H);
            this.pickDry(view[0], W);
            const f = this.flash;
            set('uSize', [W, H]);
            set('uView', view);
            set('uLevel', level ? [level.widthPx, level.heightPx] : [0, 0]);
            set('uHasSky', level?.hasSky ? 1 : 0);
            set('uAmbient', [this.ambient[0] + f * 0.75, this.ambient[1] + f * 0.8, this.ambient[2] + f]);
            set('uSkyLight', this.skyLight.map((v) => v + f * 2.5));
            set('uHaze', this.haze);
            set('uTime', this.time);
            set('uGround', ground);
            set('uWet', this.wet);
            set('uShine', options.shine ?? 0);
            set('uRain', this.rain);
            set('uLight[0]', this.positions);
            set('uLightColour[0]', this.colours);
            set('uDry[0]', this.covers);
          },
        },
        W / 2,
        H / 2,
        W + margin * 2,
        H + margin * 2,
        [`${id}_world`, level?.hasSky ? `${id}_sky` : none, this.glow?.texture ?? none],
      )
      .setScrollFactor(0)
      .setDepth(Depth.LIGHT + 1);

    // After physics has moved everyone, or the light on them would trail a frame behind
    const update = (_time: number, delta: number) => this.update(delta);
    scene.events.on(Phaser.Scenes.Events.POST_UPDATE, update);
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      scene.events.off(Phaser.Scenes.Events.POST_UPDATE, update);
      cam.setForceComposite(false);
      for (const c of captures) {
        scene.textures.remove(c.captureTexture);
        c.drawingContext.destroy(); // Phaser frees the texture with its key, but leaves the framebuffer
      }
    });
  }

  add(light: LightSource): LightSource {
    this.lights.push(light);
    return light;
  }

  remove(light: LightSource) {
    Phaser.Utils.Array.Remove(this.lights, light);
  }

  /** Street lamps: a warm halo round the head and a cone down to the pavement, from the "lamp" block of a level. */
  addStreetLamps(level: TileLevel) {
    // Head of the lamp in its block, in art pixels (lamp() in art/scripts/street_props.py)
    for (const { x, y } of level.blocksNamed('lamp')) {
      this.add({ x: x + 15 * 3, y: y + 7 * 3, radius: 240, color: 0xffbf60, strength: 1.35, cone: true, flicker: 'breathe' });
    }
  }

  /** The player is never quite in the dark: a dim light that walks along. */
  follow(sprite: Phaser.GameObjects.Sprite) {
    this.hero = { sprite, light: this.add({ x: 0, y: 0, radius: 150, color: 0xc4d0ff, strength: 0.55 }) };
    this.addCharacter(sprite);
  }

  /** Lights a character as a figure instead of a flat cut-out: a bit brighter than the walls, and the side that faces a
   *  lamp catches its light. All of it stays inside the drawing, in its own colours. */
  addCharacter(sprite: Phaser.GameObjects.Sprite) {
    const copy = () => this.scene.add.sprite(sprite.x, sprite.y, sprite.texture.key, sprite.frame.name).setOrigin(sprite.originX, sprite.originY).setBlendMode(Phaser.BlendModes.ADD);
    this.characters.push({ sprite, lift: copy(), left: copy(), right: copy() });
  }

  /** Call this before destroying a sprite that was given to addCharacter. */
  removeCharacter(sprite: Phaser.GameObjects.Sprite) {
    const i = this.characters.findIndex((c) => c.sprite === sprite);
    if (i < 0) return;
    const [{ lift, left, right }] = this.characters.splice(i, 1);
    for (const over of [lift, left, right]) over.destroy();
  }

  private update(delta: number) {
    this.time += delta / 1000;
    if (this.hero) {
      const { x, y } = this.hero.sprite.getCenter();
      Object.assign(this.hero.light, { x, y });
    }
    for (const { sprite, lift, left, right } of this.characters) {
      const { x, y } = sprite.getCenter();
      // In front of a bright window a figure is a silhouette: nothing to add there
      const open = Phaser.Math.Clamp(1.2 - Math.max(...this.lightAt(x, y)), 0, 1);
      const sides = [this.lightAt(x - 80, y, this.hero?.light), this.lightAt(x + 80, y, this.hero?.light)];
      const [l, r] = sides.map((c) => Math.max(...c));
      const place = (over: Phaser.GameObjects.Sprite, key: string, alpha: number) =>
        over
          .setPosition(sprite.x, sprite.y)
          .setTexture(key, sprite.frame.name)
          .setFlipX(sprite.flipX)
          .setAlpha(sprite.alpha * alpha)
          .setVisible(sprite.visible && alpha > 0.01)
          .setDepth(sprite.depth + 0.01);
      place(lift, sprite.texture.key, LIFT * open);
      [left, right].forEach((over, i) => {
        // Only as far as this side is lit more than the other: evenly lit means no edge at all
        const more = i === 0 ? l - r * 0.7 : r - l * 0.7;
        const facing = (i === 0) !== sprite.flipX ? 'left' : 'right';
        const c = sides[i].map((v) => 0.65 + (0.35 * v) / Math.max(0.01, i === 0 ? l : r));
        place(over, litSide(this.scene, sprite.texture.key, facing), Phaser.Math.Clamp(more * 1.6, 0, 0.8) * open);
        over.setTint(Phaser.Display.Color.GetColor(c[0] * 255, c[1] * 255, c[2] * 255));
      });
    }
  }

  /** The light falling on a world position, without the ambient. `except` leaves out a light nobody should see the
   *  source of: the one that follows the player would light up the face of whoever they talk to. */
  lightAt(x: number, y: number, except?: LightSource): Rgb {
    const out: Rgb = this.glow ? this.glow.at(x, y) : [0, 0, 0];
    for (const l of this.lights) {
      if (l === except) continue;
      const k = Math.max(0, 1 - Math.hypot(x - l.x, y - l.y) / l.radius) ** 2 * l.strength;
      if (k > 0) rgb(l.color).forEach((v, i) => (out[i] += v * k));
    }
    return out;
  }

  private strength(l: LightSource, i: number): number {
    const t = this.time;
    if (l.flicker === 'breathe') return l.strength * (0.92 + 0.08 * Math.sin(t * 1.7 + i * 2.4));
    if (l.flicker === 'fire') return l.strength * (0.8 + 0.14 * Math.sin(t * 11 + i) + 0.12 * Math.sin(t * 17.3 + i * 3));
    if (l.flicker === 'beat') return l.strength * (0.5 + Math.exp(-5 * ((t * (BPM / 60)) % 1)));
    return l.strength;
  }

  private pickDry(vx: number, W: number) {
    this.covers.fill(0);
    this.dry
      .filter((r) => r.x < vx + W && r.x + r.w > vx)
      .slice(0, MAX_DRY)
      .forEach((r, i) => this.covers.set([r.x, r.y, r.x + r.w, r.y + r.h], i * 4));
  }

  // The lights that reach into the view, nearest to its middle first
  private pickLights(vx: number, vy: number, W: number, H: number) {
    const reach = (l: LightSource) => (l.cone ? Math.max(l.radius, 320) : l.radius);
    const near = this.lights
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => {
        const r = reach(l);
        return l.strength > 0 && l.x + r > vx && l.x - r < vx + W && l.y + r > vy && l.y - r < vy + H;
      })
      .sort((a, b) => Math.abs(a.l.x - vx - W / 2) - Math.abs(b.l.x - vx - W / 2));
    this.positions.fill(0);
    this.colours.fill(0);
    near.slice(0, MAX_LIGHTS).forEach(({ l, i }, n) => {
      this.positions.set([l.x, l.y, l.radius, l.cone ? 1 : 0], n * 4);
      const s = this.strength(l, i);
      this.colours.set(rgb(l.color).map((v) => v * s), n * 3);
    });
  }
}
