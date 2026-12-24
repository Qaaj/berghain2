import * as Phaser from 'phaser';
import { FONT, MessageType } from '../config';
import { enterPlace, sayText } from '../systems/content';
import { clockText } from '../graph/night';
import { MessageQueue } from '../systems/messages';
import { BPM } from '../systems/nightlight';
import { clearSave } from '../systems/save';
import { playerState } from '../systems/state';
import { COLUMNS, STAND } from '../systems/street/passersby';
import { localise } from '../systems/text';

const S = 3;
const FLOOR = 560;
const BEAT_MS = 60000 / BPM;
const LINE_MS = 4200;
const BEAMS = [0xff2f6a, 0x9b5cff, 0x71faff, 0xff8a2c, 0x5540c0];

// Inside the Berghain, and the end of the game: you walk into the crowd while the place graph (content/places/berghain)
// says how the night went, then the title comes back. There's nothing to do here but dance.
export class ClubScene extends Phaser.Scene {
  private crowd: { sprite: Phaser.GameObjects.Sprite; y: number; phase: number }[] = [];
  private beams: { shape: Phaser.GameObjects.Triangle; phase: number }[] = [];
  private flash!: Phaser.GameObjects.Rectangle;

  constructor() {
    super('Club');
  }

  create() {
    const { width: W, height: H } = this.scale;
    clearSave(); // this night is over; the next one starts from the beginning
    this.crowd = [];
    this.beams = [];

    // The turbine hall: concrete columns going up into the dark, a haze of light low over the floor
    this.add.graphics().fillGradientStyle(0x060509, 0x060509, 0x2a1434, 0x2a1434, 1).fillRect(0, 0, W, FLOOR);
    this.add.rectangle(0, FLOOR, W, H - FLOOR, 0x24152f).setOrigin(0, 0);
    this.flash = this.add.rectangle(0, 0, W, FLOOR, 0xa060d0).setOrigin(0, 0).setAlpha(0);
    BEAMS.forEach((color, i) => {
      const x = W * (0.1 + 0.2 * i);
      const shape = this.add.triangle(x, 0, 0, 0, -90, H, 90, H, color, 0.22).setOrigin(0, 0).setBlendMode(Phaser.BlendModes.ADD);
      this.beams.push({ shape, phase: i * 1.3 });
    });
    for (const x of [90, 390, 830, 1130]) {
      this.add.rectangle(x, 0, 66, FLOOR, 0x0e0b12).setOrigin(0, 0);
      this.add.rectangle(x, 0, S, FLOOR, 0x2c2236).setOrigin(0, 0);
      this.add.rectangle(x - 9, FLOOR - 24, 84, 24, 0x0e0b12).setOrigin(0, 0);
    }

    // People, as silhouettes: a paler row at the back, you, and a black one in front
    this.row(FLOOR + 6, 62, 0x2f1f3d);
    this.row(FLOOR + 48, 74, 0x170e1f);
    const you = this.add.sprite(-60, FLOOR + 92, 'punker', 10).setOrigin(0.5, 1).play('right');
    this.tweens.add({
      targets: you,
      x: W / 2,
      duration: 5200,
      onComplete: () => {
        you.stop().setFrame(40); // facing the booth
        this.crowd.push({ sprite: you, y: you.y, phase: 0 });
      },
    });
    this.row(H - 40, 84, 0x100915);
    this.row(H + 24, 92, 0x08050b);

    const messages = new MessageQueue(this);
    const steps = enterPlace(this, messages, 'berghain');
    const caption = this.add.bitmapText(W / 2, 130, FONT, '', 14).setOrigin(0.5, 0).setCenterAlign().setMaxWidth(900).setLineSpacing(24).setAlpha(0);
    let at = 1800;
    for (const step of steps) {
      if (step.kind !== 'say') continue;
      const ms = step.ms ?? LINE_MS;
      this.time.delayedCall(at, () => {
        caption.setText(sayText(this, step));
        this.tweens.add({ targets: caption, alpha: { from: 0, to: 1 }, duration: 400, hold: ms - 1000, yoyo: true });
      });
      at += ms;
    }
    this.time.delayedCall(at + 300, () => this.finish());
    this.cameras.main.fadeIn(1200);
  }

  private row(y: number, gap: number, tint: number) {
    const { width: W } = this.scale;
    for (let x = Phaser.Math.Between(0, 20); x < W + 30; x += gap + Phaser.Math.Between(-14, 14)) {
      // The street's passers-by standing still, without their umbrellas (systems/street/passersby.ts)
      const people = (this.textures.get('street_passersby').frameTotal - 1) / COLUMNS / 2;
      const sprite = this.add
        .sprite(x, y, 'street_passersby', Phaser.Math.Between(0, people - 1) * 2 * COLUMNS + STAND)
        .setOrigin(0.5, 1)
        .setFlipX(Math.random() < 0.5)
        .setTint(tint)
        .setTintMode(Phaser.TintModes.FILL);
      this.crowd.push({ sprite, y, phase: Math.random() < 0.75 ? 0 : 0.5 }); // most are on the beat
    }
  }

  private finish() {
    const { width: W } = this.scale;
    const title = this.add.bitmapText(W / 2, 110, FONT, localise(this, 'ending.title'), MessageType.LARGE * 1.6).setOrigin(0.5, 0);
    const hint = this.add.bitmapText(W / 2, 202, FONT, localise(this, 'ending.hint'), MessageType.SMALL).setOrigin(0.5, 0).setTint(0xb3ac99);
    const { night, time } = playerState;
    const how = localise(this, night > 1 ? 'ending.when_night' : 'ending.when').replace('{time}', clockText(time)).replace('{n}', String(night));
    const when = this.add.bitmapText(W / 2, 160, FONT, how, MessageType.MEDIUM).setOrigin(0.5, 0).setTint(0xf0ece0);
    this.tweens.add({ targets: [title, when, hint], alpha: { from: 0, to: 1 }, duration: 800 });
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      this.cameras.main.fadeOut(900);
      this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Boot'));
    };
    this.input.keyboard!.once('keydown', leave);
    this.input.once('pointerdown', leave);
    this.input.gamepad?.once('down', leave);
  }

  update(time: number) {
    const beat = time / BEAT_MS;
    const kick = Math.exp(-5 * (beat % 1));
    this.flash.setAlpha(0.05 + 0.22 * kick);
    for (const { shape, phase } of this.beams) shape.setAngle(Math.sin(time * 0.0006 + phase) * 16).setAlpha(0.25 + 0.75 * kick);
    for (const { sprite, y, phase } of this.crowd) sprite.y = y - Math.round(2.4 * Math.abs(Math.sin(Math.PI * (beat + phase)))) * S;
  }
}
