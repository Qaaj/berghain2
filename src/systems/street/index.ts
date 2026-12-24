import * as Phaser from 'phaser';
import type { NightLight } from '../nightlight';
import type { TileLevel } from '../tilelevel';
import type { Weather } from '../weather';
import { Cat, Pigeons, Rat } from './animals';
import { Bottles } from './bottles';
import { Facades } from './facades';
import { Passersby } from './passersby';
import { Regulars } from './regulars';
import { Traffic } from './traffic';

// What goes on in a street whether you're there or not: people, traffic, animals, windows. None of it can hurt or
// block you, and what the regulars and the cat have to say is in the place graph like everything else. Everything finds its place from
// the level's own tile blocks and markers, so a new street comes alive without extra setup. The sheets are drawn by
// art/scripts/street_life_art.py.

const SHEETS: Record<string, [number, number]> = {
  passersby: [32, 44],
  dog: [20, 14],
  cyclists: [40, 44],
  cars: [128, 48],
  pigeons: [12, 10],
  rat: [16, 7],
  cat: [22, 16],
  window_people: [32, 48],
  doener_spit: [10, 28],
  busker: [56, 34],
  drinkers: [40, 34],
  firefolk: [64, 34],
  pingpong: [112, 34],
  bottle: [6, 11],
};

export function preloadStreetLife(scene: Phaser.Scene) {
  for (const [name, [w, h]] of Object.entries(SHEETS)) {
    scene.load.spritesheet(`street_${name}`, `street/${name}.png`, { frameWidth: w * 3, frameHeight: h * 3 });
  }
}

export interface Street {
  scene: Phaser.Scene;
  level: TileLevel;
  night: NightLight | null;
  weather: Weather;
  player: Phaser.Physics.Arcade.Sprite;
  /** Top of the pavement, where everyone's feet are. */
  ground: number;
}

/** Something that scares animals: where it is and from how far. */
export interface Threat {
  x: number;
  reach: number;
}

export class StreetLife {
  readonly traffic: Traffic;
  readonly cats: Cat[] = [];
  readonly regulars: Regulars;
  readonly bottles: Bottles;
  private passersby: Passersby;
  private facades: Facades;
  private pigeons: Pigeons;
  private rat: Rat;

  constructor(private street: Street) {
    this.traffic = new Traffic(street);
    this.passersby = new Passersby(street);
    this.facades = new Facades(street);
    this.regulars = new Regulars(street);
    this.bottles = new Bottles(street);
    this.pigeons = new Pigeons(street);
    this.rat = new Rat(street);
  }

  addCat(x: number): Cat {
    const cat = new Cat(this.street, x);
    this.cats.push(cat);
    return cat;
  }

  update(delta: number) {
    // A tab that was in the background comes back with one huge step
    const dt = Math.min(delta, 100) / 1000;
    const { player } = this.street;
    this.traffic.update(dt);
    this.passersby.update(dt);
    this.facades.update(dt);
    this.regulars.update(dt);
    this.bottles.update(dt);
    for (const cat of this.cats) cat.update(dt);
    const running = Math.abs(player.body!.velocity.x) > 500;
    this.pigeons.update(dt, [
      { x: player.getCenter().x, reach: running ? 260 : 110 },
      ...this.traffic.cyclists.map((c) => ({ x: c.sprite.x, reach: 90 })),
      ...this.cats.filter((c) => c.moving).map((c) => ({ x: c.sprite.x, reach: 60 })),
    ]);
    this.rat.update(dt);
  }
}
