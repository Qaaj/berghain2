import * as Phaser from 'phaser';
import { config, Depth, FONT, MessageType } from '../config';
import { Hud } from '../objects/Hud';
import { Player } from '../objects/Player';
import { markerTarget, NPC_ROLES } from '../graph/places';
import { addClocks, runClock } from '../systems/clock';
import { enterPlace, flow, onFlowEffect } from '../systems/content';
import { Controls } from '../systems/input';
import { MessageQueue, PlayerNotification, SpeechBubble } from '../systems/messages';
import { NightLight, type LightSource, type Rgb } from '../systems/nightlight';
import { PlaceScript } from '../systems/place';
import { autosave } from '../systems/save';
import { type District } from '../systems/state';
import { localise } from '../systems/text';
import { TileLevel } from '../systems/tilelevel';

// A train is a cab, two cars and a cab facing the other way, each drawn 3x (see art/scripts/ubahn_art.py)
const CAR_W = 384;
const SCALE = 3;
const PAD = 3; // outline padding around the art
const CONSIST = [
  { kind: 'cab', flip: false },
  { kind: 'car', flip: false },
  { kind: 'car', flip: false },
  { kind: 'cab', flip: true },
] as const;
// door positions in native pixels inside a car (a cab has its first door further back)
const DOORS: Record<string, number[]> = { car: [10, 98], cab: [38, 98] };
const DOOR_W = 20;

type TrainState = 'away' | 'arriving' | 'open' | 'leaving';

// One train line with two stops; boarding at either one rides to the other. The cab's display shows the
// station's line (the U5 cab is drawn by art/scripts/ubahn_art.py as train_cab_u5).
// `ambient` is the light on the platform between the lamps: warm on Neukölln's beige brick, cold on the green tiles.
const STATIONS: Record<District, { level: string; next: District; cab: string; ambient: Rgb }> = {
  neukoelln: { level: 'ubahn', next: 'fhain', cab: 'cab', ambient: [0.62, 0.57, 0.5] },
  fhain: { level: 'ubahn_fhain', next: 'neukoelln', cab: 'cab_u5', ambient: [0.48, 0.55, 0.57] },
};
const RIDE_MS = 4200;
// Both platforms share one place graph (content/places/ubahn); here() tells them apart
const PLACE = 'ubahn';

interface Zone {
  type: 'exit' | 'door' | 'content';
  x: number;
  width: number;
  prompt: string; // text key
  target?: string; // place.interact target
  npc?: Phaser.GameObjects.Sprite;
}

// A U-Bahn platform: Neukölln (public/assets/tilemaps/ubahn.json) or Friedrichshain (ubahn_fhain.json), built in
// the Sprite Fusion editor or by art/scripts/build_ubahn_map.py. The train is an entity that drives in, opens its
// doors, leaves, and repeats; boarding it rides to the other station.
export class UbahnScene extends Phaser.Scene {
  private player!: Player;
  private controls!: Controls;
  private hud!: Hud;
  private messages!: MessageQueue;
  private notification!: PlayerNotification;
  private bubble!: SpeechBubble;
  private script!: PlaceScript;
  private speaking: Zone | null = null;
  private zones: Zone[] = [];
  private fixedZones: Zone[] = [];
  private inFront: Zone | null = null;
  private cars: Phaser.GameObjects.Image[] = [];
  private night: NightLight | null = null;
  private carLights: LightSource[] = []; // one per car, then the headlight
  private train!: { x: number; stopX: number; awayX: number; leaveX: number };
  private trainState: TrainState = 'open';
  private leaving = false;
  private talking = false;
  private station: District = 'neukoelln';
  private arriving = false;

  constructor() {
    super('Ubahn');
  }

  init(data: { station?: District; arriving?: boolean }) {
    this.station = data?.station ?? 'neukoelln';
    this.arriving = !!data?.arriving;
  }

  create() {
    const { width: W, height: H } = this.scale;
    this.zones = [];
    this.fixedZones = [];
    this.leaving = false;
    this.talking = false;
    this.speaking = null;
    this.cars = [];
    this.carLights = [];

    this.add.rectangle(0, 0, W, H, 0x0d0c12).setOrigin(0, 0).setScrollFactor(0).setDepth(-1);
    const level = new TileLevel(this, STATIONS[this.station].level);
    // Tubes along the ceiling do most of the work; the polished platform mirrors them
    const night = NightLight.create(this, { ambient: STATIONS[this.station].ambient, haze: 0.05, shine: 0.2, level });
    this.night = night;
    addClocks(this, level);
    const people: Phaser.GameObjects.Sprite[] = [];
    this.physics.world.setBounds(0, 0, level.widthPx, level.heightPx + 200);
    this.cameras.main.setBounds(0, 0, level.widthPx, level.heightPx).setBackgroundColor(0x0d0c12);

    // The stairs are the scene's; the ticket machine and the people waiting are the place graph's
    const prompts = new Map(flow.placeTargets(PLACE).map((t) => [t.target, t.prompt]));
    const content = (target: string | null, z: Omit<Zone, 'type' | 'prompt' | 'target'>) => {
      if (target && prompts.has(target)) this.fixedZones.push({ ...z, type: 'content', target, prompt: prompts.get(target)! });
    };
    for (const m of level.markersNamed('exit')) this.fixedZones.push({ type: 'exit', x: m.x, width: m.w, prompt: 'interactable.ubahn.exit' });
    for (const m of level.markersNamed('ticket')) content(markerTarget('ticket', []), { x: m.x, width: m.w });
    for (const role of NPC_ROLES) {
      for (const m of level.markersNamed(role)) {
        const npc = this.add
          .sprite(m.x + m.w / 2 - 48, m.y - 96, 'npc', NPC_ROLES.indexOf(role))
          .setOrigin(0, 0)
          .setDepth(Depth.NPC)
          .setName(role);
        people.push(npc);
        content(markerTarget(role, []), { x: npc.x - 50, width: npc.width + 50, npc });
      }
    }

    const stop = level.markersNamed('train')[0];
    if (stop) this.buildTrain(stop.x, stop.y + 30, level.widthPx);

    const start = level.markersNamed('start')[0];
    let startX = (start ? start.x + start.w / 2 : 150) - 48;
    // Off the train: step out of the second car's first door
    const door = this.arriving ? this.doorZones()[2] : undefined;
    if (door) startX = door.x + door.width / 2 - 48;
    this.player = new Player(this, startX, (start ? start.y : level.heightPx - 96) - 100, 'jump');
    if (door) this.tweens.add({ targets: this.player, alpha: { from: 0, to: 1 }, duration: 500 });
    this.player.onAction = () => this.interact();
    night?.follow(this.player);
    for (const who of people) night?.addCharacter(who);
    this.physics.add.collider(this.player, level.solid);
    this.cameras.main.startFollow(this.player, true, 0.12, 0, -48, 0).setDeadzone(W / 3, H);

    this.controls = new Controls(this, 'normal');
    this.hud = new Hud(this);
    this.messages = new MessageQueue(this);
    this.notification = new PlayerNotification(this);
    this.bubble = new SpeechBubble(this);
    // People answer from over their heads, the ticket machine from over yours
    this.script = new PlaceScript(this, this.bubble, {
      defaultMs: 2600,
      here: () => this.here(),
      position: () => {
        const npc = this.speaking?.npc;
        return npc ? { x: npc.x + 48, y: npc.y - 6 } : { x: this.player.x + 48, y: this.player.y - 6 };
      },
    });
    onFlowEffect(this, (e) => {
      if (e.fn === 'emit' && e.id === 'ubahn.board') this.board();
    });
    autosave(this, { station: this.station, arriving: this.arriving });
    // The station's name, bigger when you step off a train
    this.script.play(enterPlace(this, this.messages, PLACE, this.here()));

    if (config.debug) this.physics.world.createDebugGraphic();
    this.cameras.main.fadeIn(300);
  }

  private here() {
    return this.arriving ? [this.station, 'arriving'] : [this.station];
  }

  // ------------------------------------------------------------------ train
  private buildTrain(stopX: number, bottomY: number, levelW: number) {
    this.train = { x: stopX, stopX, awayX: levelW + 400, leaveX: stopX - CAR_W * CONSIST.length - 400 };
    CONSIST.forEach((c, i) => {
      const img = this.add
        .image(stopX + i * CAR_W, bottomY, `${this.trainKey(c.kind)}_open`)
        .setOrigin(0, 1)
        .setFlipX(c.flip)
        .setDepth(2.5);
      this.cars.push(img);
      const light = this.night?.add({ x: 0, y: bottomY - 170, radius: 270, color: 0xfff0c0, strength: 0.5 });
      if (light) this.carLights.push(light);
    });
    const headlight = this.night?.add({ x: 0, y: bottomY - 70, radius: 300, color: 0xfff8e0, strength: 0.9 });
    if (headlight) this.carLights.push(headlight);
    this.moveTrain(stopX);
    this.trainState = 'open';
    this.setDoors(true);
    this.time.delayedCall(9000, () => this.leaveStation());
  }

  private moveTrain(x: number) {
    this.train.x = x;
    this.cars.forEach((img, i) => img.setX(x + i * CAR_W));
    // The train always pulls in and out to the left
    this.carLights.forEach((l, i) => (l.x = i < this.cars.length ? x + (i + 0.5) * CAR_W : x - 20));
  }

  private trainKey(kind: 'cab' | 'car') {
    return `ubahn_train_${kind === 'cab' ? STATIONS[this.station].cab : kind}`;
  }

  private setDoors(open: boolean) {
    CONSIST.forEach((c, i) => this.cars[i].setTexture(`${this.trainKey(c.kind)}${open ? '_open' : ''}`));
  }

  private leaveStation() {
    if (this.trainState !== 'open') return;
    this.setDoors(false);
    this.trainState = 'leaving';
    this.messages.show(localise(this, 'ubahn.closing'), MessageType.SMALL);
    this.time.delayedCall(1500, () => {
      this.cameras.main.shake(900, 0.002);
      this.tweenTrain(this.train.leaveX, 4500, 'Cubic.easeIn', () => {
        this.trainState = 'away';
        this.time.delayedCall(7000, () => this.arrive());
      });
    });
  }

  private arrive() {
    this.moveTrain(this.train.awayX);
    this.trainState = 'arriving';
    this.messages.show(localise(this, `ubahn.${this.station}.announce`), MessageType.MEDIUM);
    this.cameras.main.shake(900, 0.002);
    this.tweenTrain(this.train.stopX, 5000, 'Cubic.easeOut', () => {
      this.setDoors(true);
      this.trainState = 'open';
      this.time.delayedCall(10000, () => this.leaveStation());
    });
  }

  private tweenTrain(to: number, ms: number, ease: string, done: () => void) {
    const state = { x: this.train.x };
    this.tweens.add({ targets: state, x: to, duration: ms, ease, onUpdate: () => this.moveTrain(state.x), onComplete: done });
  }

  private doorZones(): Zone[] {
    if (this.trainState !== 'open') return [];
    const zones: Zone[] = [];
    CONSIST.forEach((c, i) => {
      for (const dx of DOORS[c.kind]) {
        const native = c.flip ? 128 - dx - DOOR_W : dx; // a flipped car mirrors its doors
        zones.push({ type: 'door', x: this.train.x + i * CAR_W + (native + PAD) * SCALE, width: DOOR_W * SCALE, prompt: 'interactable.ubahn.door' });
      }
    });
    return zones;
  }

  // ------------------------------------------------------------ interaction
  update(_time: number, delta: number) {
    this.controls.update();
    this.zones = [...this.fixedZones, ...this.doorZones()];
    const x = this.player.body.center.x;
    this.inFront = this.zones.find((z) => x > z.x + 5 && x < z.x + z.width - 5) ?? null;
    if (this.inFront && !this.leaving && !this.talking && !this.bubble.active) {
      const key = this.inFront.prompt;
      this.notification.show(key, localise(this, key));
    } else {
      this.notification.hide();
    }
    this.player.tick(this.controls);
    this.notification.follow(this.player.body);
    this.hud.update();
    runClock(this, this.player, delta);
  }

  private interact(): boolean {
    const zone = this.inFront;
    const p = this.player;
    if (this.leaving || !zone || !this.controls.actionJustPressed || p.mode !== 'ground') return false;
    this.notification.hide();

    switch (zone.type) {
      case 'exit':
        this.leaving = true;
        p.freeze();
        this.cameras.main.fadeOut(400);
        this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Street', { district: this.station }));
        return true;
      // Getting on is the place graph's decision (do you have a ticket?); it answers with ubahn.board
      case 'door':
      case 'content': {
        const steps = flow.interact(PLACE, zone.target ?? 'train', this.here());
        if (!steps) return false;
        this.speaking = zone;
        this.script.play(steps);
        return true;
      }
    }
  }

  private board() {
    if (this.leaving) return;
    this.leaving = true;
    this.player.freeze();
    this.tweens.add({ targets: this.player, alpha: 0, duration: 400 });
    this.cameras.main.fadeOut(900);
    this.cameras.main.once('camerafadeoutcomplete', () => this.ride());
  }

  // The view from inside the carriage: tunnel lamps race past the windows under the next-stop display, then
  // the other station's scene starts with the train standing at the platform.
  private ride() {
    const { width: W, height: H } = this.scale;
    const next = STATIONS[this.station].next;
    const top = 170;
    const bottom = 400;
    const ui = (o: Phaser.GameObjects.Components.ScrollFactor & Phaser.GameObjects.Components.Depth, depth: number) =>
      o.setScrollFactor(0).setDepth(Depth.HUD + depth);

    ui(this.add.rectangle(0, 0, W, H, 0x07080c).setOrigin(0, 0), 0);
    for (let i = 0; i < 6; i++) {
      // tunnel lamps at two heights, and the dark ribs of the tunnel wall
      const lamp = ui(this.add.rectangle(W + 60, i % 2 ? top + 40 : top + 150, 46, 8, 0xffd27a).setOrigin(0, 0), 1);
      const rib = ui(this.add.rectangle(W + 60, top, 30, bottom - top, 0x16171e).setOrigin(0, 0), 1);
      this.tweens.add({ targets: lamp, x: -80, duration: 520, delay: i * 190, repeat: -1 });
      this.tweens.add({ targets: rib, x: -80, duration: 380, delay: i * 140 + 60, repeat: -1 });
    }
    ui(this.add.rectangle(0, top + 108, W, 3, 0x1e2028).setOrigin(0, 0), 1); // cables along the wall

    // carriage interior around three windows
    const wall = 0xcfc6ac;
    ui(this.add.rectangle(0, 0, W, top, wall).setOrigin(0, 0), 2);
    ui(this.add.rectangle(0, bottom, W, H - bottom, wall).setOrigin(0, 0), 2);
    for (const [x, w] of [[0, 80], [420, 50], [810, 50], [1200, 80]]) ui(this.add.rectangle(x, top, w, bottom - top, wall).setOrigin(0, 0), 2);
    ui(this.add.rectangle(0, top - 30, W, 6, 0x9a9aa0).setOrigin(0, 0), 3); // grab rail
    ui(this.add.rectangle(0, bottom + 60, W, H - bottom - 60, 0x2a3d5a).setOrigin(0, 0), 3); // seat backs
    for (let x = 0; x < W; x += 24) ui(this.add.rectangle(x, bottom + 80 + ((x / 24) % 2) * 30, 8, 8, 0xd6a90e).setOrigin(0, 0), 3);

    // next-stop display
    ui(this.add.rectangle(W / 2, 40, 760, 74, 0x0d0c10).setOrigin(0.5, 0).setStrokeStyle(4, 0x3c3a3a), 3);
    ui(this.add.bitmapText(W / 2, 56, FONT, localise(this, 'ubahn.nextstop'), MessageType.SMALL).setOrigin(0.5, 0).setTint(0xffb000), 4);
    ui(this.add.bitmapText(W / 2, 84, FONT, localise(this, `ubahn.${next}.name`), MessageType.SMALL).setOrigin(0.5, 0).setTint(0xffb000), 4);

    this.cameras.main.fadeIn(400);
    this.cameras.main.shake(RIDE_MS, 0.0015);
    this.time.delayedCall(RIDE_MS - 600, () => {
      this.cameras.main.fadeOut(600);
      this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Ubahn', { station: next, arriving: true }));
    });
  }
}
