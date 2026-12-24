import * as Phaser from 'phaser';
import type { Street } from '.';
import { Depth } from '../../config';
import { playerState } from '../state';

// Empties people leave standing about, worth their Pfand at the Späti: one place each per `bottle` marker. Which are
// there is remembered (playerState.bottles), and some time after you take one somebody leaves another, never while
// you're looking. Picking one up is the place graph's `bottle`.
const AGAIN_S = [50, 130]; // until the next one
const AT_START = 0.7; // how many of the places have one when a game begins
const GLINT_S = 3.1;

export class Bottles {
  readonly spots: { id: string; sprite: Phaser.GameObjects.Sprite; phase: number }[] = [];
  private t = 0;

  constructor(private street: Street) {
    const { scene, level, night, ground } = street;
    level.markersNamed('bottle').forEach((m, i) => {
      const id = `${level.key}@${m.x / level.map.tileWidth}`;
      // The first few are always there, so a new game never starts without Pfand to find
      playerState.bottles[id] ??= i < 3 || Math.random() < AT_START ? 0 : playerState.streetTime + this.wait();
      const sprite = scene.add.sprite(m.x + m.w / 2, ground, 'street_bottle', 0).setOrigin(0.5, 1).setDepth(Depth.NPC + 0.2);
      sprite.setVisible(this.due(id));
      night?.addCharacter(sprite);
      this.spots.push({ id, sprite, phase: i * 0.7 });
    });
  }

  take(id: string) {
    playerState.bottles[id] = playerState.streetTime + this.wait();
    this.spots.find((s) => s.id === id)?.sprite.setVisible(false);
  }

  update(dt: number) {
    this.t += dt;
    playerState.streetTime += dt * 1000;
    const view = this.street.scene.cameras.main.worldView;
    for (const { id, sprite, phase } of this.spots) {
      if (!sprite.visible) sprite.setVisible(this.due(id) && (sprite.x < view.left - 50 || sprite.x > view.right + 50));
      // A glint now and then: green glass on a dark pavement is easy to miss
      sprite.setFrame((this.t + phase) % GLINT_S < 0.25 ? 1 : 0);
    }
  }

  private due(id: string) {
    return playerState.bottles[id] <= playerState.streetTime;
  }

  private wait() {
    return Phaser.Math.Between(AGAIN_S[0], AGAIN_S[1]) * 1000;
  }
}
