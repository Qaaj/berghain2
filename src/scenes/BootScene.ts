import * as Phaser from 'phaser';
import { config, FONT, MessageType } from '../config';
import { localise } from '../systems/text';
import { createPlayerAnimations } from '../objects/Player';
import { newGame } from '../systems/content';
import { loadGame, resumeGame, type SavedGame } from '../systems/save';
import { preloadItems, preloadTalkArt } from '../systems/dialogue';
import { preloadInspectArt } from '../systems/inspect';
import { PAD_KEYS } from '../systems/overlay';
import { preloadStreetLife } from '../systems/street';
import { TileLevel } from '../systems/tilelevel';

// Props drawn for the Späti in Aseprite (art/scripts/spati_art.py)
const SPATI_PROPS = [
  'counter', 'shopkeeper', 'gondola', 'magazine_rack', 'crates', 'freezer', 'cig_wall',
  'poster_party', 'poster_beer', 'poster_hours', 'neon_open', 'plant', 'trash_bin',
  'doormat', 'cat', 'pfand', 'clock',
];

// Props drawn for the record shop (art/scripts/dj_art.py)
const DJ_PROPS = [
  'dj_booth', 'dj', 'record_bin', 'record_wall', 'speaker', 'neon_records', 'poster_techno',
  'disco_ball', 'listening_station', 'sofa', 'doormat_dj',
];

// Port of OG preload_assets_command + app_boot state (title screen)
export class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  preload() {
    if (this.textures.exists('logo')) return; // back here after the ending: it's all loaded
    this.load.setPath('assets/');
    TileLevel.preload(this, 'street');
    TileLevel.preload(this, 'ubahn');
    TileLevel.preload(this, 'ubahn_fhain');
    TileLevel.preload(this, 'fhain');
    for (const part of ['cab', 'car', 'cab_open', 'car_open', 'cab_u5', 'cab_u5_open']) this.load.image(`ubahn_train_${part}`, `ubahn/train_${part}.png`);
    this.load.json('text', 'localisation/data.json');
    this.load.tilemapTiledJSON('building', 'tilemaps/building.json');
    this.load.image('spati_tiles', 'building/spati/spati_tiles.png');
    for (const name of SPATI_PROPS) this.load.image(`spati_${name}`, `building/spati/${name}.png`);
    this.load.tilemapTiledJSON('dj', 'tilemaps/dj.json');
    this.load.image('dj_tiles', 'building/dj/dj_tiles.png');
    for (const name of DJ_PROPS) this.load.image(`dj_${name}`, `building/dj/${name}.png`);
    preloadItems(this);
    preloadInspectArt(this);
    preloadTalkArt(this);
    this.load.image('spati_fridge', 'building/inside/spati_fridge.png');
    this.load.bitmapFont(FONT, 'fonts/carrier_command.png', 'fonts/carrier_command.xml');
    this.load.spritesheet('punker', 'punker.png', { frameWidth: 96, frameHeight: 96 });
    this.load.spritesheet('npc', 'npc.png', { frameWidth: 96, frameHeight: 96 });
    this.load.spritesheet('fire_bin', 'fire_bin.png', { frameWidth: 24, frameHeight: 48 });
    preloadStreetLife(this);
    this.load.image('logo', 'logo.png');
  }

  create() {
    createPlayerAnimations(this);
    if (!this.anims.exists('burn')) this.anims.create({
      key: 'burn',
      frames: this.anims.generateFrameNumbers('fire_bin', { start: 0, end: 2 }),
      frameRate: 10,
      repeat: -1,
    });

    // A key and a click can both arrive before the street takes over; the story should start once
    let started = false;
    const start = (saved?: SavedGame) => {
      if (started) return;
      started = true;
      if (saved) return resumeGame(this, saved);
      newGame();
      this.scene.start('Street', { district: 'neukoelln' }); // said out loud: without data a scene keeps its last
    };
    if (config.skipIntro) {
      start();
      return;
    }

    const { width, height } = this.scale;
    const logo = this.add.image(width / 2, height / 2 - 150, 'logo').setOrigin(0.5, 0);
    const y = logo.y + logo.height + 50;
    const saved = loadGame();
    if (saved) return this.menu(y, [['menu.continue', () => start(saved)], ['menu.newgame', () => start()]]);

    this.add.bitmapText(width / 2, y, FONT, localise(this, 'menu.presskey'), MessageType.LARGE / 1.6).setOrigin(0.5, 0);
    this.input.keyboard!.once('keydown', () => start());
    this.input.once('pointerdown', () => start());
    this.input.gamepad?.once('down', () => start());
  }

  private menu(y: number, items: [key: string, pick: () => void][]) {
    let at = 0;
    const labels = items.map(([key, pick], i) =>
      this.add
        .bitmapText(this.scale.width / 2, y + i * 40, FONT, localise(this, key), MessageType.LARGE / 1.6)
        .setOrigin(0.5, 0)
        .setInteractive({ useHandCursor: true })
        .on('pointerover', () => select(i))
        .on('pointerdown', pick),
    );
    const select = (i: number) => {
      at = (i + items.length) % items.length;
      labels.forEach((l, j) => l.setTint(j === at ? 0xffffff : 0x5b5a5a));
    };
    select(0);
    const press = (code: string) => {
      if (['ArrowUp', 'KeyW'].includes(code)) select(at - 1);
      if (['ArrowDown', 'KeyS'].includes(code)) select(at + 1);
      if (['Enter', 'Space', 'KeyE'].includes(code)) items[at][1]();
    };
    this.input.keyboard!.on('keydown', (e: KeyboardEvent) => press(e.code));
    this.input.gamepad?.on('down', (_pad: Phaser.Input.Gamepad.Gamepad, button: Phaser.Input.Gamepad.Button) => press(PAD_KEYS[button.index] ?? ''));
  }
}
