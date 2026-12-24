import * as Phaser from 'phaser';
import { Depth, MessageType } from '../config';
import { dawn } from './clock';
import type { MessageQueue } from './messages';
import type { NightLight, Rgb } from './nightlight';
import { playerState, type WeatherKind } from './state';
import { localise } from './text';
import type { TileLevel } from './tilelevel';

const PX = 3; // one native pixel at the game's 3x scale
const KINDS: WeatherKind[] = ['clear', 'rain', 'snow', 'wind'];
const SPELL_MS = { min: 60_000, max: 120_000 };
// How long a kind takes to fade fully in or out; the old one thins out while the new one builds up
const FADE_MS = 7000;
// Time constant (ms) of the wind easing towards the new spell's strength and direction
const WIND_EASE_MS = 2500;
// Steady wind (px/s, before gusts) for each kind; the direction is rolled per spell
const BASE_WIND: Record<WeatherKind, number> = { clear: 10, rain: 50, snow: 30, wind: 170 };
// The street gets wet within seconds of proper rain and takes a few minutes to dry
const SOAK_MS = 9000;
const DRY_MS = 150_000;
// What each kind does to the night: the light that is everywhere, the sky, and how much light hangs in the air
const NIGHT: Record<WeatherKind, { ambient: Rgb; sky: Rgb; haze: number }> = {
  clear: { ambient: [0.36, 0.41, 0.7], sky: [1, 1, 1.15], haze: 0.1 },
  rain: { ambient: [0.29, 0.36, 0.6], sky: [0.6, 0.68, 0.9], haze: 0.17 },
  snow: { ambient: [0.53, 0.6, 0.9], sky: [1.2, 1.25, 1.7], haze: 0.17 },
  wind: { ambient: [0.33, 0.37, 0.62], sky: [0.85, 0.85, 1], haze: 0.07 },
};
const MORNING: { ambient: Rgb; sky: Rgb; haze: number } = { ambient: [0.92, 0.8, 0.86], sky: [1, 1, 1], haze: 0.12 };
const mix = (from: Rgb, to: Rgb, k: number) => from.map((v, i) => v + (to[i] - v) * k) as Rgb;
const blend = (from: Rgb, to: Rgb, k: number) => from.map((v, i) => v + to[i] * k) as Rgb;

// A handful of 1-3 native pixel shapes, drawn here rather than through the art pipeline because they are too
// small to be worth an .aseprite each. Colours come from spriteart.P.
function makeTextures(scene: Phaser.Scene) {
  if (scene.textures.exists('wx_rain')) return;
  const g = scene.make.graphics({}, false);
  const tex = (key: string, w: number, h: number, draw: () => void) => {
    g.clear();
    draw();
    g.generateTexture(key, w * PX, h * PX);
  };
  const px = (color: number, x: number, y: number, w = 1, h = 1, alpha = 1) =>
    g.fillStyle(color, alpha).fillRect(x * PX, y * PX, w * PX, h * PX);

  tex('wx_rain', 1, 5, () => {
    px(0xb0bac8, 0, 0, 1, 2, 0.35);
    px(0xb0bac8, 0, 2, 1, 3, 0.8);
  });
  tex('wx_splash', 1, 1, () => px(0xb0bac8, 0, 0));
  // frames: big flake | small flake
  tex('wx_snow', 3, 2, () => {
    px(0xf0ece0, 0, 0, 2, 2);
    px(0xdcd6c6, 2, 0);
  });
  // frames: leaf | flyer (a bit of torn paper)
  tex('wx_debris', 6, 2, () => {
    px(0x8a6240, 0, 0, 2, 1);
    px(0xc46927, 1, 1, 2, 1);
    px(0xdcd6c6, 3, 0, 3, 2);
    px(0x807e7e, 4, 1);
  });
  // A wisp of moving air, faint at both ends so it never reads as a solid dash
  tex('wx_gust', 8, 1, () => {
    px(0xdcd6c6, 0, 0, 2, 1, 0.15);
    px(0xdcd6c6, 2, 0, 3, 1, 0.4);
    px(0xdcd6c6, 5, 0, 2, 1, 0.55);
    px(0xdcd6c6, 7, 0, 1, 1, 0.25);
  });
  g.destroy();

  const add = (key: string, frames: [string, number, number, number][]) => {
    const t = scene.textures.get(key);
    for (const [name, x, w, h] of frames) t.add(name, 0, x * PX, 0, w * PX, h * PX);
  };
  add('wx_snow', [['big', 0, 2, 2], ['small', 2, 1, 1]]);
  add('wx_debris', [['leaf', 0, 3, 2], ['flyer', 3, 3, 2]]);
}

type Particle = Phaser.GameObjects.Particles.Particle;

// How a wind-borne particle moves: it is dragged towards `mult` times the current wind (so it speeds up and slows
// down with the gusts instead of flying at its launch speed) and bobs on a sine of `amp` px at `freq` rad/s.
interface Drift {
  mult: number;
  drag: number;
  amp: number;
  freq: number;
  phase: number;
}

// Street weather: clear, rain, snow or wind. Particles live in world space (emitters at 0,0) but spawn across
// whatever the camera shows, so they stay put when the camera scrolls. The weather turns by itself every minute
// or two of street time and is remembered in playerState while you're indoors.
export class Weather {
  kind: WeatherKind = 'clear';
  /** Current wind in px/s, positive blows to the right. */
  wind = 0;
  private dir = 1;
  /** Steady wind before gusts; eases towards dir * BASE_WIND[kind] so a new spell doesn't yank the particles. */
  private baseWind = 0;
  /** How far each kind is faded in, 0..1. */
  private level: Record<WeatherKind, number> = { clear: 0, rain: 0, snow: 0, wind: 0 };
  private layers!: { kind: WeatherKind; emitters: Phaser.GameObjects.Particles.ParticleEmitter[]; freq: number[] }[];
  private t = 0;
  private nextFlash = 0;
  private ground: number[];
  private lightning = 0; // 0..1, fades out
  // Particles are pooled, so this is refilled on every emit
  private drift = new WeakMap<Particle, Drift>();
  private tileW: number;
  private rain: Phaser.GameObjects.Particles.ParticleEmitter;
  private splash: Phaser.GameObjects.Particles.ParticleEmitter;
  private snow: Phaser.GameObjects.Particles.ParticleEmitter;
  private gusts: Phaser.GameObjects.Particles.ParticleEmitter;
  private debris: Phaser.GameObjects.Particles.ParticleEmitter;

  constructor(
    private scene: Phaser.Scene,
    level: TileLevel,
    private messages: MessageQueue,
    private night: NightLight | null,
  ) {
    makeTextures(scene);
    // Rain splashes and snow settles on the pavement (and on platforms)
    this.ground = level.groundLine();
    this.tileW = level.map.tileWidth;
    const cam = scene.cameras.main;
    const { width: W } = scene.scale;

    // Spawn along a line above the view, wide enough that slanted rain still covers the upwind edge
    const sky = (y: number) => ({
      getRandomPoint: (p: Phaser.Types.Math.Vector2Like) => {
        p.x = cam.scrollX - 200 + Math.random() * (W + 400);
        p.y = y;
      },
    });
    // Spawn just off the upwind edge of the view, between the rooftops and the pavement
    const upwind = (minHeight: number) => ({
      getRandomPoint: (p: Phaser.Types.Math.Vector2Like) => {
        p.x = this.wind >= 0 ? cam.scrollX - 40 : cam.scrollX + W + 40;
        const g = this.groundAt(p.x < 0 ? 0 : p.x);
        p.y = g - 6 - Math.random() * (g - minHeight);
      },
    });
    const landed = { type: 'onEnter' as const, source: { contains: (x: number, y: number) => y >= this.groundAt(x) } };

    this.splash = scene.add.particles(0, 0, 'wx_splash', {
      emitting: false,
      speedX: { min: -50, max: 50 },
      speedY: { min: -170, max: -70 },
      gravityY: 900,
      lifespan: 220,
    });
    this.rain = scene.add.particles(0, 0, 'wx_rain', {
      emitting: false,
      emitZone: { type: 'random', source: sky(-20) },
      deathZone: landed,
      speedY: { min: 820, max: 980 },
      speedX: { onEmit: () => this.wind * 1.6 },
      rotate: { onEmit: () => -Phaser.Math.RadToDeg(Math.atan2(this.wind * 1.6, 900)) },
      alpha: { min: 0.45, max: 1 },
      lifespan: 2000,
      frequency: 10,
      quantity: 4,
      deathCallback: (p: Phaser.GameObjects.Particles.Particle) => {
        if (Math.random() < 0.5) this.splash.emitParticleAt(p.x, this.groundAt(p.x) - 1, 2);
      },
    });
    this.snow = scene.add.particles(0, 0, 'wx_snow', {
      emitting: false,
      frame: ['big', 'small', 'small'],
      emitZone: { type: 'random', source: sky(-10) },
      deathZone: landed,
      speedY: { min: 45, max: 110 },
      speedX: { onEmit: () => this.wind * 0.9 + Phaser.Math.Between(-20, 20) },
      lifespan: 20_000,
      frequency: 40,
      quantity: 2,
    });
    // Anywhere in view between the rooftops and the pavement; wisps fade in, so they can start mid-screen
    const inView = (minHeight: number) => ({
      getRandomPoint: (p: Phaser.Types.Math.Vector2Like) => {
        p.x = cam.scrollX + Math.random() * W;
        const g = this.groundAt(p.x);
        p.y = g - 20 - Math.random() * (g - 20 - minHeight);
      },
    });
    this.gusts = scene.add.particles(0, 0, 'wx_gust', {
      emitting: false,
      emitZone: { type: 'random', source: inView(200) },
      ...this.drifting(() => ({
        mult: Phaser.Math.FloatBetween(1.6, 2.2),
        drag: 3,
        amp: Phaser.Math.FloatBetween(4, 12),
        freq: Phaser.Math.FloatBetween(3, 6),
        phase: Math.random() * Math.PI * 2,
      })),
      // Lie along the direction of travel, so the wisp tilts as it rides the wave
      rotate: { onEmit: () => 0, onUpdate: (p: Particle) => Phaser.Math.RadToDeg(Math.atan2(p.velocityY, p.velocityX)) },
      alpha: { onEmit: () => 0, onUpdate: (_p: Particle, _k: string, t: number) => 0.8 * Math.sin(Math.PI * t) },
      scaleX: { onEmit: () => 0.5, onUpdate: (_p: Particle, _k: string, t: number) => 0.5 + 0.7 * Math.sin(Math.PI * t) },
      scaleY: 1,
      lifespan: { min: 1200, max: 2000 },
      frequency: 110,
    });
    this.debris = scene.add.particles(0, 0, 'wx_debris', {
      emitting: false,
      frame: ['leaf', 'leaf', 'flyer'],
      emitZone: { type: 'random', source: upwind(380) },
      deathZone: landed,
      ...this.drifting(
        () => ({
          mult: Phaser.Math.FloatBetween(1.1, 1.7),
          drag: 1.2,
          amp: Phaser.Math.FloatBetween(10, 30),
          freq: Phaser.Math.FloatBetween(2, 4.5),
          phase: Math.random() * Math.PI * 2,
        }),
        () => Phaser.Math.Between(-60, 10),
      ),
      gravityY: 70,
      rotate: { start: 0, end: 540 },
      lifespan: 6000,
      frequency: 90,
    });
    for (const e of [this.splash, this.rain, this.snow, this.gusts, this.debris]) e.setDepth(Depth.WEATHER);
    // Splashes come from raindrops, so they only need to dim with them, not be emitted at a rate
    const layer = (kind: WeatherKind, ...emitters: Phaser.GameObjects.Particles.ParticleEmitter[]) => ({
      kind,
      emitters,
      freq: emitters.map((e) => e.frequency),
    });
    this.layers = [
      layer('rain', this.rain),
      { kind: 'rain', emitters: [this.splash], freq: [0] },
      layer('snow', this.snow),
      layer('wind', this.gusts, this.debris),
    ];

    if (!playerState.weather) {
      playerState.weather = Phaser.Utils.Array.GetRandom(KINDS);
      playerState.weatherLeft = Phaser.Math.Between(SPELL_MS.min, SPELL_MS.max);
    }
    this.set(playerState.weather, false);
  }

  /** Switch the weather; with `announce` the change is shown as a title message and crossfades over FADE_MS,
   *  without it (entering the street) the weather is simply there. */
  set(kind: WeatherKind, announce = true) {
    this.kind = kind;
    playerState.weather = kind;
    this.dir = Math.random() < 0.5 ? -1 : 1;
    this.nextFlash = this.t + Phaser.Math.Between(4000, 12000);
    if (!announce) {
      for (const k of KINDS) this.level[k] = k === kind ? 1 : 0;
      this.baseWind = this.dir * BASE_WIND[kind];
      if (kind === 'rain') playerState.wet = 1;
    }
    this.applyLevels();
    if (announce) this.messages.show(localise(this.scene, `weather.${kind}`), MessageType.SMALL);
  }

  update(delta: number) {
    this.t += delta;
    const step = delta / FADE_MS;
    for (const k of KINDS) {
      this.level[k] = Phaser.Math.Clamp(this.level[k] + (k === this.kind ? step : -step), 0, 1);
    }
    this.applyLevels();

    this.baseWind += (this.dir * BASE_WIND[this.kind] - this.baseWind) * (1 - Math.exp(-delta / WIND_EASE_MS));
    // Two slow sines make irregular gusts between roughly 20% and 120% of the base wind
    const gust = 0.7 + 0.3 * Math.sin(this.t / 1700) + 0.2 * Math.sin(this.t / 530);
    this.wind = this.baseWind * gust;

    // No lightning until the storm has properly rolled in
    if (this.kind === 'rain' && this.level.rain > 0.7 && this.t >= this.nextFlash) {
      this.nextFlash = this.t + Phaser.Math.Between(8000, 20000);
      this.lightning = 1;
      this.scene.time.delayedCall(160, () => (this.lightning = 0.7));
    }
    this.lightning = Math.max(0, this.lightning - delta / 220);
    if (this.level.rain > 0.3) playerState.wet = Math.min(1, playerState.wet + (delta / SOAK_MS) * this.level.rain);
    else playerState.wet = Math.max(0, playerState.wet - delta / DRY_MS);

    playerState.weatherLeft -= delta;
    if (playerState.weatherLeft <= 0) {
      playerState.weatherLeft = Phaser.Math.Between(SPELL_MS.min, SPELL_MS.max);
      this.set(Phaser.Utils.Array.GetRandom(KINDS.filter((k) => k !== this.kind)));
    }
  }

  // Drive the emitters and the light from the fade levels. A fading kind emits fewer particles and dims the ones
  // still in the air, so it thins out instead of cutting off; at zero it stops and drops what's left (invisible).
  private applyLevels() {
    for (const { kind, emitters, freq } of this.layers) {
      const l = this.level[kind];
      const eased = l * l * (3 - 2 * l);
      emitters.forEach((e, i) => {
        e.setAlpha(eased);
        if (!freq[i]) return;
        if (l <= 0) {
          if (e.emitting || e.getAliveParticleCount()) e.stop(true);
          return;
        }
        // Assigned directly: setFrequency would restart the flow timer every frame. Capped so a barely-there
        // kind doesn't leave a huge countdown behind when it starts building up again.
        e.frequency = freq[i] / Math.max(eased, 0.05);
        if (!e.emitting) e.start();
      });
    }

    // Blend the light by how faded-in each kind is, so the street changes with the weather instead of jumping
    const night = this.night;
    if (!night) return;
    const total = KINDS.reduce((sum, k) => sum + this.level[k], 0) || 1;
    let ambient: Rgb = [0, 0, 0];
    let sky: Rgb = [0, 0, 0];
    let haze = 0;
    for (const k of KINDS) {
      const w = this.level[k] / total;
      ambient = blend(ambient, NIGHT[k].ambient, w);
      sky = blend(sky, NIGHT[k].sky, w);
      haze += NIGHT[k].haze * w;
    }
    // The morning takes over from whatever the night was like
    const k = dawn();
    ambient = mix(ambient, MORNING.ambient, k);
    sky = mix(sky, MORNING.sky, k);
    haze += (MORNING.haze - haze) * k;
    Object.assign(night, { ambient, skyLight: sky, haze, wet: playerState.wet, rain: this.level.rain, flash: this.lightning });
  }

  // Emitter ops that move a particle with the wind (see Drift). speedX runs before speedY on emit, so it rolls the
  // particle's drift and speedY reads it back.
  private drifting(roll: () => Drift, speedY = () => 0) {
    const d = (p: Particle) => this.drift.get(p)!;
    return {
      speedX: {
        onEmit: (p?: Particle) => {
          const drift = roll();
          this.drift.set(p!, drift);
          return this.wind * drift.mult;
        },
      },
      speedY: { onEmit: (p?: Particle) => speedY() + d(p!).amp * d(p!).freq * Math.cos(d(p!).phase) },
      accelerationX: {
        onEmit: () => 0,
        onUpdate: (p: Particle) => (this.wind * d(p).mult - p.velocityX) * d(p).drag,
      },
      accelerationY: {
        onEmit: () => 0,
        onUpdate: (p: Particle, _k: string, t: number) => {
          const { amp, freq, phase } = d(p);
          return -amp * freq * freq * Math.sin(freq * ((t * p.life) / 1000) + phase);
        },
      },
    };
  }

  private groundAt(x: number) {
    const col = Phaser.Math.Clamp(Math.floor(x / this.tileW), 0, this.ground.length - 1);
    return this.ground[col];
  }
}
