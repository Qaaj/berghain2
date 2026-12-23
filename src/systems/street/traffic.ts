import * as Phaser from 'phaser';
import type { Street } from '.';
import type { LightSource } from '../nightlight';

// The road runs between the pavement and you, along the bottom of the view: cars drive past in front of everything,
// low enough not to hide anybody. Right-hand traffic seen from the road: the far lane goes left.
const LANES = [
  { dir: -1, above: 42, depth: 21 },
  { dir: 1, above: 33, depth: 22 },
] as const;
const CAR = { half: 192, colours: 3, taxi: 2, cruise: [380, 480], accel: 260, brake: 420, gap: 45 };
const EVERY = [8, 22]; // s between cars, per lane
const CYCLIST_EVERY = [14, 34];
const GREEN = 2; // phase of the traffic light (AMPEL in StreetScene)

type Dir = 1 | -1;

interface Car {
  sprite: Phaser.GameObjects.Sprite;
  colour: number;
  v: number;
  cruise: number;
  travelled: number;
  head: LightSource;
  tail: LightSource;
  boxes: { x: number; y: number; w: number; h: number }[]; // body and cabin, which the wet road must not mirror over
}

interface Cyclist {
  sprite: Phaser.GameObjects.Sprite;
  rider: number;
  dir: Dir;
  speed: number;
  travelled: number;
  lamp: LightSource;
}

const between = ([a, b]: number[]) => Phaser.Math.FloatBetween(a, b);

export class Traffic {
  /** Which phase the traffic lights are in; without any lights nobody has to stop. */
  signal = GREEN;
  readonly cyclists: Cyclist[] = [];
  private lanes = LANES.map((l) => ({ ...l, cars: [] as Car[], next: between([1, 6]) }));
  private nextCyclist = between([5, 15]);
  private crossing: { left: number; right: number } | null;

  constructor(private street: Street) {
    const stripes = street.level.blocksNamed('crosswalk_top');
    this.crossing = stripes.length ? { left: Math.min(...stripes.map((s) => s.x)), right: Math.max(...stripes.map((s) => s.x + s.w)) } : null;
  }

  update(dt: number) {
    const cam = this.street.scene.cameras.main;
    const [left, right] = [cam.scrollX, cam.scrollX + cam.width];

    for (const lane of this.lanes) {
      lane.next -= dt;
      const entry = lane.dir > 0 ? left - 320 : right + 320;
      if (lane.next <= 0 && lane.cars.every((c) => Math.abs(c.sprite.x - entry) > CAR.half * 2 + 160)) {
        lane.next = between(EVERY);
        lane.cars.push(this.addCar(entry, lane.dir, lane.above, lane.depth));
      }
      for (const car of lane.cars) this.drive(car, lane.dir, lane.cars, dt);
      lane.cars = lane.cars.filter((car) => {
        const gone = car.sprite.x < left - 900 || car.sprite.x > right + 900;
        if (gone) this.removeCar(car);
        return !gone;
      });
    }

    this.nextCyclist -= dt;
    if (this.nextCyclist <= 0) {
      this.nextCyclist = between(CYCLIST_EVERY);
      const dir: Dir = Math.random() < 0.5 ? 1 : -1;
      this.addCyclist(dir > 0 ? left - 120 : right + 120, dir);
    }
    for (let i = this.cyclists.length - 1; i >= 0; i--) {
      const c = this.cyclists[i];
      const step = c.speed * dt;
      c.travelled += step;
      c.sprite.x += c.dir * step;
      c.sprite.setFrame(c.rider * 4 + (Math.floor(c.travelled / 32) % 4));
      c.lamp.x = c.sprite.x + c.dir * 80;
      if (c.sprite.x > left - 400 && c.sprite.x < right + 400) continue;
      this.street.night?.removeCharacter(c.sprite);
      this.street.night?.remove(c.lamp);
      c.sprite.destroy();
      this.cyclists.splice(i, 1);
    }
  }

  private addCar(x: number, dir: Dir, above: number, depth: number): Car {
    const { scene, night, ground } = this.street;
    let colour = Phaser.Math.Between(0, CAR.colours - 1);
    if (colour === CAR.taxi && dir < 0) colour++; // the one whose sign reads right when it's flipped
    const top = ground - above;
    const sprite = scene.add.sprite(x, top, 'street_cars', colour * 2).setOrigin(0.5, 0).setDepth(depth).setFlipX(dir < 0);
    const cruise = between(CAR.cruise);
    const car: Car = {
      sprite,
      colour,
      cruise,
      v: cruise,
      travelled: 0,
      head: { x, y: top + 88, radius: 250, color: 0xfff0c4, strength: 0.95 },
      tail: { x, y: top + 88, radius: 110, color: 0xff3040, strength: 0.5 },
      // Art pixels: car() in art/scripts/street_props.py
      boxes: [
        { x, y: top + 24 * 3, w: 124 * 3, h: 24 * 3 },
        { x, y: top + 11 * 3, w: 72 * 3, h: 13 * 3 },
      ],
    };
    night?.add(car.head);
    night?.add(car.tail);
    night?.dry.push(...car.boxes);
    return car;
  }

  private removeCar(car: Car) {
    const { night } = this.street;
    night?.remove(car.head);
    night?.remove(car.tail);
    if (night) for (const b of car.boxes) Phaser.Utils.Array.Remove(night.dry, b);
    car.sprite.destroy();
  }

  private drive(car: Car, dir: Dir, lane: Car[], dt: number) {
    const front = car.sprite.x + dir * CAR.half;
    let room = Infinity; // px to where the bumper has to stop
    for (const other of lane) {
      const ahead = (other.sprite.x - car.sprite.x) * dir;
      if (other !== car && ahead > 0) room = Math.min(room, ahead - CAR.half * 2 - CAR.gap);
    }
    if (this.crossing && this.signal !== GREEN) {
      const line = (dir > 0 ? this.crossing.left - 24 : this.crossing.right + 24) - front;
      // Too close to still stop, or already over it: drive on
      if (line * dir > -6 && car.v ** 2 / (2 * CAR.brake) < line * dir + 20) room = Math.min(room, line * dir);
    }
    // The speed from which it can still stop in the room there is
    const wanted = Math.min(car.cruise, Math.sqrt(2 * CAR.brake * Math.max(0, room - 2)));
    const braking = wanted < car.v - 1 || car.v < 5;
    car.v = wanted < car.v ? wanted : Math.min(wanted, car.v + CAR.accel * dt);
    const step = car.v * dt;
    car.travelled += step;
    car.sprite.x += dir * step;
    car.sprite.setFrame(car.colour * 2 + (Math.floor(car.travelled / 14) % 2));

    const { x } = car.sprite;
    car.head.x = x + dir * (CAR.half + 40);
    car.tail.x = x - dir * (CAR.half - 10);
    car.tail.strength = braking ? 1.1 : 0.5;
    for (const b of car.boxes) b.x = x - b.w / 2;
  }

  private addCyclist(x: number, dir: Dir) {
    const { scene, night, ground } = this.street;
    const sprite = scene.add.sprite(x, ground, 'street_cyclists', 0).setOrigin(0.5, 1).setDepth(6.9).setFlipX(dir < 0);
    night?.addCharacter(sprite);
    const lamp = { x, y: ground - 50, radius: 150, color: 0xfff4d0, strength: 0.6 };
    night?.add(lamp);
    this.cyclists.push({ sprite, rider: Phaser.Math.Between(0, 1), dir, speed: between([300, 390]), travelled: 0, lamp });
  }
}
