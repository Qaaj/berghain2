import * as Phaser from 'phaser';
import type { Street } from '.';
import { Depth } from '../../config';

// The people who hang out on the plaza, each group one sprite standing at its marker: a busker, two friends on a
// bench, whoever is warming up at the burning bin, a game of ping-pong. When it rains the ones with something to lose
// pack up, and once it's dry they're back the next time you come by, never while you're looking. What they say when you talk to them is in the place graph (their target is
// the marker's name).
const PX = 3;
const FADE_S = 0.8;

interface Kind {
  /** Which frame shows after `t` seconds. */
  frame: (t: number) => number;
  allWeather?: boolean;
}

// Drinking takes turns: frames of the drinkers sheet and how long each lasts (s)
const EVENING: [number, number][] = [[0, 1.6], [3, 1.4], [0, 0.5], [4, 1.8], [1, 1.3], [0, 2.2], [4, 1.1], [3, 2], [0, 0.4], [5, 1], [0, 0.3], [2, 1.4], [1, 1.2], [0, 2.6]];
const EVENING_S = EVENING.reduce((sum, [, s]) => sum + s, 0);

const KINDS: Record<string, Kind> = {
  busker: { frame: (t) => Math.floor(t * 5.5) % 4 },
  drinkers: {
    frame: (t) => {
      let left = t % EVENING_S;
      return EVENING.find(([, s]) => (left -= s) < 0)?.[0] ?? 0;
    },
  },
  firefolk: { frame: (t) => (t % 5 < 1.8 ? Math.floor(t * 7) % 4 : 0), allWeather: true },
  pingpong: { frame: (t) => Math.floor(t * 9) % 8 },
};

interface Group {
  marker: string;
  sprite: Phaser.GameObjects.Sprite;
  t: number;
  notes?: Phaser.GameObjects.Particles.ParticleEmitter;
}

export class Regulars {
  readonly groups: Group[] = [];

  constructor(private street: Street) {
    const { scene, level, night, weather, ground } = street;
    for (const [marker, kind] of Object.entries(KINDS)) {
      for (const m of level.markersNamed(marker)) {
        const sprite = scene.add.sprite(m.x + m.w / 2, ground, `street_${marker}`, 0).setOrigin(0.5, 1).setDepth(Depth.NPC);
        night?.addCharacter(sprite);
        const here = kind.allWeather || weather.kind !== 'rain';
        sprite.setAlpha(here ? 1 : 0).setVisible(here);
        this.groups.push({ marker, sprite, t: Math.random() * 10, notes: marker === 'busker' ? this.makeNotes(sprite) : undefined });
      }
    }
  }

  update(dt: number) {
    const raining = this.street.weather.kind === 'rain';
    const view = this.street.scene.cameras.main.worldView;
    for (const g of this.groups) {
      const kind = KINDS[g.marker];
      g.t += dt;
      const half = g.sprite.displayWidth / 2 + 50;
      const seen = g.sprite.x + half > view.left && g.sprite.x - half < view.right;
      const here = kind.allWeather || (!raining && (g.sprite.visible || !seen));
      const alpha = here && !seen ? 1 : Phaser.Math.Clamp(g.sprite.alpha + (here ? dt : -dt) / FADE_S, 0, 1);
      g.sprite.setAlpha(alpha).setVisible(alpha > 0).setFrame(kind.frame(g.t));
      if (g.notes) g.notes.emitting = here;
    }
  }

  // Music, drawn: notes of a few art pixels that drift off with the wind
  private makeNotes(busker: Phaser.GameObjects.Sprite) {
    const { scene, weather } = this.street;
    if (!scene.textures.exists('street_notes')) {
      const g = scene.make.graphics({}, false);
      const px = (color: number, x: number, y: number, w: number, h: number) => g.fillStyle(color).fillRect(x * PX, y * PX, w * PX, h * PX);
      px(0xffd23c, 0, 4, 2, 2); px(0xffd23c, 2, 0, 1, 6); px(0xffd23c, 3, 1, 1, 2);
      px(0x71faff, 5, 4, 2, 2); px(0x71faff, 6, 0, 1, 5); px(0x71faff, 9, 3, 2, 2); px(0x71faff, 10, 0, 1, 4); px(0x71faff, 6, 0, 5, 1);
      g.generateTexture('street_notes', 11 * PX, 6 * PX);
      g.destroy();
      const t = scene.textures.get('street_notes');
      t.add('one', 0, 0, 0, 4 * PX, 6 * PX);
      t.add('two', 0, 5 * PX, 0, 6 * PX, 6 * PX);
    }
    return scene.add
      .particles(busker.x + 6, busker.y - 66, 'street_notes', {
        frame: ['one', 'two'],
        speedY: { min: -46, max: -28 },
        speedX: { onEmit: () => Phaser.Math.Between(-14, 26) + weather.wind * 0.4 },
        alpha: { start: 0.95, end: 0 },
        lifespan: 2400,
        frequency: 720,
      })
      .setDepth(Depth.NPC + 0.5);
  }
}
