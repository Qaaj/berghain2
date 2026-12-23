import * as Phaser from 'phaser';
import type { Street, Threat } from '.';

const { FloatBetween, Between } = Phaser.Math;
const pick = Phaser.Utils.Array.GetRandom;

interface Pigeon {
  sprite: Phaser.GameObjects.Sprite;
  home: number;
  state: 'stand' | 'peck' | 'walk' | 'fly' | 'away';
  t: number; // s left in this state
  phase: number;
  vx: number;
  vy: number;
}

// Pigeons live where there's litter. They potter about until something comes too close, then the whole lot takes off;
// they're back once you've gone.
export class Pigeons {
  private birds: Pigeon[] = [];

  constructor(private street: Street) {
    const { scene, level, ground } = street;
    for (const litter of [...level.blocksNamed('litter_a'), ...level.blocksNamed('litter_b')]) {
      const home = litter.x + litter.w / 2;
      for (let i = Between(2, 4); i > 0; i--) {
        const sprite = scene.add.sprite(home + Between(-70, 70), ground, 'street_pigeons', 0).setOrigin(0.5, 1).setDepth(7.5).setFlipX(Math.random() < 0.5);
        this.birds.push({ sprite, home, state: 'stand', t: FloatBetween(0, 2), phase: Math.random() * 4, vx: 0, vy: 0 });
      }
    }
  }

  update(dt: number, threats: Threat[]) {
    for (const b of this.birds) {
      const s = b.sprite;
      b.t -= dt;
      b.phase += dt;
      if (b.state === 'away') {
        // Only comes down again where nobody is looking
        const cam = this.street.scene.cameras.main;
        const seen = b.home > cam.scrollX - 150 && b.home < cam.scrollX + cam.width + 150;
        if (b.t <= 0 && !seen) {
          s.setPosition(b.home + Between(-70, 70), this.street.ground).setVisible(true);
          this.settle(b);
        }
        continue;
      }
      if (b.state === 'fly') {
        if (b.t > 0) continue; // a moment before the last ones notice
        s.x += b.vx * dt;
        s.y += b.vy * dt;
        b.vy -= 60 * dt;
        s.setFrame(4 + [0, 1, 2, 1][Math.floor(b.phase * 16) % 4]).setDepth(19);
        if (s.y < -40) {
          b.state = 'away';
          b.t = FloatBetween(12, 30);
          s.setVisible(false);
        }
        continue;
      }
      const scare = threats.find((t) => Math.abs(t.x - s.x) < t.reach);
      if (scare) {
        const away = Math.sign(s.x - scare.x) || 1;
        Object.assign(b, { state: 'fly', t: FloatBetween(0, 0.18), vx: away * FloatBetween(110, 260), vy: FloatBetween(-300, -190) });
        s.setFlipX(away < 0);
        continue;
      }
      if (b.t <= 0) this.settle(b);
      if (b.state === 'walk') {
        s.x += (s.flipX ? -1 : 1) * 26 * dt;
        s.setFrame(2 + (Math.floor(b.phase * 7) % 2));
      } else s.setFrame(b.state === 'peck' && b.phase % 0.5 < 0.28 ? 1 : 0);
    }
  }

  private settle(b: Pigeon) {
    b.state = pick(['stand', 'peck', 'peck', 'walk']);
    b.t = FloatBetween(0.6, 2.4);
    b.sprite.setDepth(7.5);
    // Stays around its crumbs
    if (b.state === 'walk') b.sprite.setFlipX(Math.abs(b.sprite.x - b.home) > 80 ? b.sprite.x > b.home : Math.random() < 0.5);
  }
}

const HIDEOUTS = ['bin_black', 'bin_black_full', 'trash_bags', 'litfass'];

// Now and then a rat bolts from the rubbish as you walk up to it, to the next hideout or out of sight. It runs behind
// everything on the pavement, so it disappears into whatever it runs to.
export class Rat {
  private sprite: Phaser.GameObjects.Sprite;
  private hideouts: number[];
  private rest = FloatBetween(2, 8);
  private run: { dir: number; to: number | null; t: number } | null = null;

  constructor(private street: Street) {
    this.sprite = street.scene.add.sprite(0, street.ground, 'street_rat', 0).setOrigin(0.5, 1).setDepth(3.5).setVisible(false);
    this.hideouts = HIDEOUTS.flatMap((h) => street.level.blocksNamed(h).map((b) => b.x + b.w / 2));
  }

  update(dt: number) {
    const cam = this.street.scene.cameras.main;
    const s = this.sprite;
    if (this.run) {
      const { dir, to } = this.run;
      this.run.t += dt;
      s.x += dir * 400 * dt;
      s.setFrame(Math.floor(this.run.t * 18) % 3);
      if (to !== null ? (to - s.x) * dir <= 0 : s.x < cam.scrollX - 60 || s.x > cam.scrollX + cam.width + 60) {
        s.setVisible(false);
        this.run = null;
        this.rest = FloatBetween(12, 30);
      }
      return;
    }
    this.rest -= dt;
    if (this.rest > 0) return;
    const player = this.street.player.getCenter().x;
    const from = this.hideouts.find((h) => Math.abs(h - player) > 90 && Math.abs(h - player) < 300);
    if (from === undefined) return;
    const dir = Math.sign(from - player);
    const next = this.hideouts.map((h) => (h - from) * dir).filter((d) => d > 150 && d < 700);
    this.run = { dir, to: next.length ? from + dir * Math.min(...next) : null, t: 0 };
    s.setPosition(from, this.street.ground).setFlipX(dir < 0).setVisible(true);
  }
}

const CAT = { stroll: 75, trot: 210, roam: 190, followS: 35, beside: 80 };

// The street cat sits around, strolls a bit, and comes along for a while when you've petted it.
export class Cat {
  readonly sprite: Phaser.GameObjects.Sprite;
  private to: number | null = null;
  private wait = FloatBetween(5, 14);
  private following = 0; // s left of being your friend
  private t = Math.random() * 10;

  constructor(
    private street: Street,
    private home: number,
  ) {
    this.sprite = street.scene.add.sprite(home, street.ground, 'street_cat', 0).setOrigin(0.5, 1).setDepth(7.8);
    street.night?.addCharacter(this.sprite);
  }

  get moving() {
    return this.to !== null;
  }

  /** Too busy walking along with you to be petted again. */
  get busy() {
    return this.following > 0;
  }

  pet() {
    this.to = null;
    this.wait = 2.2; // enjoys it first
    this.following = CAT.followS;
  }

  update(dt: number) {
    const s = this.sprite;
    const player = this.street.player.getCenter().x;
    this.t += dt;
    this.wait -= dt;
    const gap = player - s.x;
    if (this.following > 0) {
      this.following -= dt;
      // Lost you, or had enough: this is home now
      if (Math.abs(gap) > 900 || this.following <= 0) {
        this.following = 0;
        this.home = s.x;
        this.to = null;
        this.wait = FloatBetween(5, 14);
      } else if (this.wait <= 0) {
        // Sets off when you're a few steps away and stops at your heels, instead of fidgeting along with every step
        const limit = this.to === null ? CAT.beside + 60 : CAT.beside;
        this.to = Math.abs(gap) > limit ? player - Math.sign(gap) * CAT.beside : null;
      }
    } else if (this.to === null && this.wait <= 0) this.to = Phaser.Math.Clamp(this.home + Between(-CAT.roam, CAT.roam), 60, this.street.level.widthPx - 60);

    if (this.to === null) {
      s.setFrame(this.t % 5 < 1.1 && this.t % 0.55 < 0.3 ? 1 : 0);
      if (this.following > 0 && Math.abs(gap) > 10) s.setFlipX(gap < 0);
      return;
    }
    const left = this.to - s.x;
    const speed = this.following > 0 ? CAT.trot : CAT.stroll;
    const step = Math.min(Math.abs(left), speed * dt);
    s.x += Math.sign(left) * step;
    if (left) s.setFlipX(left < 0);
    s.setFrame(2 + (Math.floor((this.t * speed) / 20) % 4));
    if (Math.abs(left) - step < 1) {
      this.to = null;
      if (this.following <= 0) this.wait = FloatBetween(6, 18);
    }
  }
}
