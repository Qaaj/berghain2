import * as Phaser from 'phaser';
import { Depth, FONT } from '../config';
import { clockText, NIGHT_MIN } from '../graph/night';
import { addMenu } from '../systems/menu';
import { nextNight } from '../systems/state';
import { localise } from '../systems/text';

const READ_MS = 1600; // before the menu comes up: you were probably still pressing keys

// 06:00 and you're not in the Berghain: an overlay over wherever that happened. Sleep, and it's 22:00 on your own
// street again (what that costs is nextNight in systems/state.ts). Going back to the title keeps the saved game, which
// continues at this choice.
export class MorningScene extends Phaser.Scene {
  private from = '';

  constructor() {
    super('Morning');
  }

  init(data: { from: string }) {
    this.from = data.from;
  }

  create() {
    const { width: W, height: H } = this.scale;
    // The HUD and prompts of the scene underneath have nothing left to say
    const under = this.scene.get(this.from).children.list as (Phaser.GameObjects.GameObject & { depth: number; setVisible(v: boolean): void })[];
    for (const o of under) if (o.depth >= Depth.NOTIFICATION) o.setVisible(false);

    // Outside the sky already says it; indoors the room has to go dim for the text
    const shade = this.add.rectangle(0, 0, W, H, 0x121114).setOrigin(0, 0);
    this.tweens.add({ targets: shade, alpha: { from: 0, to: this.from === 'Street' ? 0.45 : 0.75 }, duration: 700 });
    this.line(170, clockText(NIGHT_MIN), 56, 0xffffff);
    this.line(262, localise(this, 'morning.line'), 16, 0xf0ece0);
    this.line(302, localise(this, 'morning.keep'), 11, 0xb3ac99);

    let left = false;
    const leave = (go: () => void) => () => {
      if (left) return;
      left = true;
      this.cameras.main.fadeOut(700);
      this.cameras.main.once('camerafadeoutcomplete', () => {
        this.scene.stop(this.from);
        go();
      });
    };
    this.time.delayedCall(READ_MS, () =>
      addMenu(
        this,
        372,
        [
          ['morning.sleep', leave(() => {
            nextNight();
            this.scene.start('Street', { district: 'neukoelln' });
          })],
          ['morning.title', leave(() => this.scene.start('Boot'))],
        ],
        { on: 0xd2d631, off: 0xb3ac99 }, // brighter than the title's: there's a sky behind it
      ),
    );
  }

  private line(y: number, text: string, size: number, tint: number) {
    const at = (dy: number, colour: number) => this.add.bitmapText(this.scale.width / 2, y + dy, FONT, text, size).setOrigin(0.5, 0).setTint(colour);
    this.tweens.add({ targets: [at(3, 0x121114), at(0, tint)], alpha: { from: 0, to: 1 }, duration: 500 });
  }
}
