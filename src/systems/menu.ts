import * as Phaser from 'phaser';
import { FONT, MessageType } from '../config';
import { PAD_KEYS } from './overlay';
import { localise } from './text';

export type MenuItem = [key: string, pick: () => void];

/** A few lines of text to choose from with keys, mouse or gamepad: the title screen and the morning after. */
export function addMenu(scene: Phaser.Scene, y: number, items: MenuItem[], colours = { on: 0xffffff, off: 0x5b5a5a }) {
  let at = 0;
  const labels = items.map(([key, pick], i) =>
    scene.add
      .bitmapText(scene.scale.width / 2, y + i * 40, FONT, localise(scene, key), MessageType.LARGE / 1.6)
      .setOrigin(0.5, 0)
      .setInteractive({ useHandCursor: true })
      .on('pointerover', () => select(i))
      .on('pointerdown', pick),
  );
  const select = (i: number) => {
    at = (i + items.length) % items.length;
    labels.forEach((l, j) => l.setTint(j === at ? colours.on : colours.off));
  };
  select(0);
  const press = (code: string) => {
    if (['ArrowUp', 'KeyW'].includes(code)) select(at - 1);
    if (['ArrowDown', 'KeyS'].includes(code)) select(at + 1);
    if (['Enter', 'Space', 'KeyE'].includes(code)) items[at][1]();
  };
  scene.input.keyboard!.on('keydown', (e: KeyboardEvent) => !e.repeat && press(e.code));
  scene.input.gamepad?.on('down', (_pad: Phaser.Input.Gamepad.Gamepad, button: Phaser.Input.Gamepad.Button) => press(PAD_KEYS[button.index] ?? ''));
}
