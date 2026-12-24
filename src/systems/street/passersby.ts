import * as Phaser from 'phaser';
import type { Street } from '.';

// Sheet: two rows per person (dry, umbrella) of 8 walking frames and one standing still
export const COLUMNS = 9;
export const STAND = 8;
// A foot on the ground moves back this many px per frame, so walking at this rate doesn't look like skating
const PX_PER_FRAME = 7.5;
const DEPTH = 6.5; // behind the people who have something to say
const PLAYER_HALF = 48;

// In sheet order. Speed in px/s; the player walks at 200.
const PEOPLE = [
  { speed: 105, stops: 0.05 }, // raver with a beer for the road
  { speed: 80, stops: 0.12 }, // on her phone
  { speed: 52, stops: 0.05 }, // with a shopping trolley
  { speed: 90, stops: 0.1 }, // tourist with a suitcase
  { speed: 75, stops: 0.14, dog: true },
  { speed: 125, stops: 0.02 }, // headphones on
];
const DOG_AHEAD = 66;

interface Walker {
  look: number;
  sprite: Phaser.GameObjects.Sprite;
  dir: 1 | -1;
  phase: number; // frames walked
  pause: number; // s left standing still
  door: number | null; // x of the door or stairs they're going to
  leaving: boolean;
  umbrella: boolean;
  react: number; // s until they notice that the rain started or stopped
  dog?: { sprite: Phaser.GameObjects.Sprite; lead: Phaser.GameObjects.Graphics };
}

// People on their way somewhere: along the street, or out of and into the shops and the U-Bahn. There are only ever a
// few, around the player; they come from outside the view or through a door.
export class Passersby {
  private walkers: Walker[] = [];
  private doors: number[];
  private next = 2;
  private seeded = false;

  constructor(private street: Street) {
    this.doors = ['door', 'djdoor', 'ubahn'].flatMap((d) => street.level.markersNamed(d).map((m) => m.x + m.w / 2));
  }

  update(dt: number) {
    const { scene, weather, player } = this.street;
    const cam = scene.cameras.main;
    const [left, right] = [cam.scrollX, cam.scrollX + cam.width];
    const raining = weather.kind === 'rain';

    if (!this.seeded) {
      this.seeded = true;
      for (let i = 0; i < 3; i++) {
        const x = Phaser.Math.Between(left + 60, right - 60);
        if (Math.abs(x - player.x - PLAYER_HALF) > 100) this.add(x, raining);
      }
    }
    this.next -= dt;
    if (this.next <= 0) {
      this.next = Phaser.Math.FloatBetween(2, 5) * (raining ? 1.8 : 1);
      if (this.walkers.length < (raining ? 3 : 5)) this.arrive(left, right, raining);
    }

    this.walkers = this.walkers.filter((w) => {
      this.walk(w, dt, raining);
      const gone = w.sprite.alpha <= 0 || w.sprite.x < left - 400 || w.sprite.x > right + 400;
      if (gone) this.remove(w);
      return !gone;
    });
  }

  private arrive(left: number, right: number, raining: boolean) {
    const doors = this.doors.filter((x) => x > left + 40 && x < right - 40);
    if (doors.length && Math.random() < 0.3) {
      this.add(Phaser.Utils.Array.GetRandom(doors), raining)?.sprite.setAlpha(0.01); // fades in, out of the doorway
      return;
    }
    const fromLeft = Math.random() < 0.5;
    this.add(fromLeft ? left - 110 : right + 110, raining, fromLeft ? 1 : -1);
  }

  private add(x: number, umbrella: boolean, dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1): Walker | null {
    const { scene, night, ground } = this.street;
    const free = PEOPLE.map((_, i) => i).filter((i) => !this.walkers.some((w) => w.look === i));
    if (!free.length) return null;
    const look = Phaser.Utils.Array.GetRandom(free);
    const sprite = scene.add.sprite(x, ground, 'street_passersby', look * COLUMNS * 2 + STAND).setOrigin(0.5, 1).setDepth(DEPTH + look * 0.05);
    night?.addCharacter(sprite);
    const ahead = this.doors.filter((d) => (d - x) * dir > 250 && (d - x) * dir < 1800);
    const door = ahead.length && Math.random() < 0.4 ? Phaser.Utils.Array.GetRandom(ahead) : null;
    const w: Walker = { look, sprite, dir, phase: Math.random() * 8, pause: 0, door, leaving: false, umbrella, react: 0 };
    if (PEOPLE[look].dog) {
      const dog = scene.add.sprite(x + dir * DOG_AHEAD, ground, 'street_dog', 4).setOrigin(0.5, 1).setDepth(sprite.depth + 0.02);
      night?.addCharacter(dog);
      w.dog = { sprite: dog, lead: scene.add.graphics().setDepth(sprite.depth + 0.015) };
    }
    this.walkers.push(w);
    return w;
  }

  private remove(w: Walker) {
    this.street.night?.removeCharacter(w.sprite);
    w.sprite.destroy();
    if (!w.dog) return;
    this.street.night?.removeCharacter(w.dog.sprite);
    w.dog.sprite.destroy();
    w.dog.lead.destroy();
  }

  private walk(w: Walker, dt: number, raining: boolean) {
    const { speed, stops } = PEOPLE[w.look];
    // Not everybody opens their umbrella at the same moment
    if (w.umbrella === raining) w.react = Phaser.Math.FloatBetween(0.5, 4);
    else if ((w.react -= dt) <= 0) w.umbrella = raining;

    if (w.leaving) w.sprite.alpha = Math.max(0, w.sprite.alpha - dt * 2.5);
    else {
      w.sprite.alpha = Math.min(1, w.sprite.alpha + dt * 2.5);
      if (w.pause > 0) w.pause -= dt;
      else {
        if (!raining && Math.random() < stops * dt) w.pause = Phaser.Math.FloatBetween(2, 5);
        const step = speed * (raining ? 1.3 : 1) * dt;
        w.sprite.x += w.dir * step;
        w.phase += step / PX_PER_FRAME;
        if (w.door !== null && (w.door - w.sprite.x) * w.dir <= 0) w.leaving = true;
      }
    }
    const still = w.leaving || w.pause > 0;
    const frame = still ? STAND : Math.floor(w.phase) % 8;
    w.sprite.setFrame((w.look * 2 + (w.umbrella ? 1 : 0)) * COLUMNS + frame).setFlipX(w.dir < 0);

    if (!w.dog) return;
    const { sprite: dog, lead } = w.dog;
    const { x, y, alpha } = w.sprite;
    dog.setPosition(x + w.dir * (DOG_AHEAD + 5 * Math.sin(w.phase / 5)), y).setFlipX(w.dir < 0).setAlpha(alpha);
    dog.setFrame(still ? (w.pause % 2 > 0.8 ? 5 : 4) : Math.floor(w.phase / 1.5) % 4);
    // From the hand (art pixels: see person() and dog()) to the collar, sagging a bit
    const hand = { x: x + w.dir * 12, y: y - 39 };
    const collar = { x: dog.x + w.dir * 10, y: y - 22 };
    lead.clear().lineStyle(3, 0xbe2633, alpha);
    lead.beginPath().moveTo(hand.x, hand.y).lineTo((hand.x + collar.x) / 2, (hand.y + collar.y) / 2 + 6).lineTo(collar.x, collar.y).strokePath();
  }
}
