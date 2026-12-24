import * as Phaser from 'phaser';
import { config, MessageType } from '../config';
import { zoneTarget } from '../graph/places';
import { Hud } from '../objects/Hud';
import { Player } from '../objects/Player';
import { addClockHands, runClock, SHOP_CLOCK } from '../systems/clock';
import { enterPlace, flow } from '../systems/content';
import { Controls } from '../systems/input';
import { MessageQueue, PlayerNotification, SpeechBubble } from '../systems/messages';
import { NightLight, type LightSource, type Rgb } from '../systems/nightlight';
import { PlaceScript } from '../systems/place';
import { autosave } from '../systems/save';
import { playerState } from '../systems/state';
import { localise } from '../systems/text';

type TiledObject = Phaser.Types.Tilemaps.TiledObject;

// Tiled properties come through as an object (old format) or an array (new format)
function prop<T = unknown>(obj: TiledObject, name: string): T | undefined {
  const p = obj.properties as unknown;
  if (Array.isArray(p)) return p.find((x: { name: string }) => x.name === name)?.value;
  return (p as Record<string, unknown> | undefined)?.[name] as T | undefined;
}

interface Zone {
  id: string;
  rect: Phaser.Geom.Rectangle;
  prompt: string; // text key
}

export type ShopId = 'spati' | 'dj';

// Each interior: its generated map (art/scripts/build_<shop>_map.py), the tileset name inside that map,
// and where the person behind the counter talks from. What happens in it is its place graph, content/places/<shop>.
// `ambient` is the light in the room before anything in it shines.
const INTERIORS: Record<ShopId, { map: string; tiles: string; keeper: { x: number; y: number }; ambient: Rgb }> = {
  spati: { map: 'building', tiles: 'spati_tiles', keeper: { x: 603, y: 92 }, ambient: [0.78, 0.72, 0.72] },
  dj: { map: 'dj', tiles: 'dj_tiles', keeper: { x: 384, y: 68 }, ambient: [0.62, 0.53, 0.82] },
};

// Props that give off light, by name; it comes from their middle
const PROP_LIGHTS: Record<string, Omit<LightSource, 'x' | 'y'>> = {
  neon_open: { color: 0xff4d5e, radius: 190, strength: 0.9 },
  cig_wall: { color: 0xffd890, radius: 260, strength: 0.6 },
  fridge: { color: 0x9fe8ff, radius: 190, strength: 0.5 },
  freezer: { color: 0xcfeaff, radius: 170, strength: 0.4 },
  pfand: { color: 0x6dff9a, radius: 150, strength: 0.6 },
  gondola: { color: 0xffe2b0, radius: 300, strength: 0.45 }, // the ceiling lamp over the snacks
  neon_records: { color: 0xff71f0, radius: 280, strength: 0.9 },
  dj_booth: { color: 0x9b5cff, radius: 280, strength: 0.7, flicker: 'beat' },
  speaker: { color: 0xff2f6a, radius: 150, strength: 0.4, flicker: 'beat' },
  listening_station: { color: 0x71faff, radius: 170, strength: 0.7 },
};
// What the disco ball throws around the room
const SPARKS = { count: 7, colors: [0xffffff, 0xff9df5, 0x9dfcff], radius: 62, strength: 1.3 };

// The shop interiors (the Späti and the record shop): compact top-down rooms built from
// art/scripts/<shop>_art.py and the generated maps in public/assets/tilemaps/. Props are depth
// sorted by their feet so you can walk behind tall ones.
export class BuildingScene extends Phaser.Scene {
  private player!: Player;
  private controls!: Controls;
  private hud!: Hud;
  private messages!: MessageQueue;
  private notification!: PlayerNotification;
  private bubble!: SpeechBubble;
  private script!: PlaceScript;
  private zones: Zone[] = [];
  private current: Zone | null = null;
  private leaving = false;
  private shop: ShopId = 'spati';
  private night: NightLight | null = null;
  private sparks: LightSource[] = [];
  private room = { w: 0, h: 0 };

  constructor() {
    super({ key: 'Building', physics: { arcade: { gravity: { x: 0, y: 0 } } } });
  }

  init(data: { shop?: ShopId }) {
    this.shop = data.shop ?? 'spati';
  }

  create() {
    this.leaving = false;
    this.zones = [];
    this.current = null;
    this.cameras.main.setBackgroundColor(0x000000);

    const interior = INTERIORS[this.shop];
    const map = this.make.tilemap({ key: interior.map });
    const tiles = map.addTilesetImage(interior.tiles, interior.tiles)!;
    map.createLayer('roomLayer', tiles)!.setDepth(0);

    // Centre the small room in the view instead of following the player
    const { width: W, height: H } = this.scale;
    this.cameras.main.setScroll(-(W - map.widthInPixels) / 2, -(H - map.heightInPixels) / 2);
    this.physics.world.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
    this.room = { w: map.widthInPixels, h: map.heightInPixels };
    this.sparks = [];
    this.night = NightLight.create(this, { ambient: interior.ambient, haze: 0.07 });

    const walls = this.physics.add.staticGroup();
    for (const o of map.getObjectLayer('collisionsLayer')?.objects ?? []) {
      walls.add(this.add.zone(o.x!, o.y!, o.width!, o.height!).setOrigin(0, 0));
    }

    // The exit is the scene's; every other zone is interactive when the place graph has a node for it
    const prompts = new Map(flow.placeTargets(this.shop).map((t) => [t.target, t.prompt]));
    const objects = map.getObjectLayer('objectsLayer')?.objects ?? [];
    for (const o of objects) {
      const type = prop<string>(o, 'type');
      if (type === 'prop' || type === 'decor' || type === 'flat') this.placeProp(o, type);
      else if (type === 'interact') {
        const id = prop<string>(o, 'id')!;
        const target = zoneTarget(id);
        const prompt = target ? prompts.get(target) : 'interactable.object.exit';
        if (prompt) this.zones.push({ id, rect: new Phaser.Geom.Rectangle(o.x!, o.y!, o.width!, o.height!), prompt });
      }
    }

    const start = objects.find((o) => prop(o, 'type') === 'playerStart');
    this.player = new Player(this, start?.x ?? 0, start?.y ?? 0, 'inside');
    this.player.onAction = () => this.interact();
    this.night?.addCharacter(this.player);
    this.physics.add.collider(this.player, walls);

    const pickups = this.physics.add.staticGroup();
    for (const o of objects.filter((o) => prop(o, 'type') === 'pickup')) {
      // Remembered per placement, not by name: you can carry a bottle from the street and still find this one
      const place = `${this.shop}:${o.name}@${o.x},${o.y}`;
      if (playerState.looted.includes(place)) continue;
      // For sale: the place graph has something to say about it, so it isn't just picked up
      if (prompts.has(o.name!)) {
        this.add.image(o.x!, o.y!, String(prop(o, 'spriteName'))).setOrigin(0, 0).setDepth(o.y! + o.height!);
        continue;
      }
      pickups
        .create(o.x!, o.y!, String(prop(o, 'spriteName')))
        .setOrigin(0, 0)
        .setDepth(o.y! + o.height!)
        .setName(o.name!)
        .setData('place', place)
        .refreshBody();
    }
    this.physics.add.overlap(this.player, pickups, (_p, item) => this.pickUp(item as Phaser.Physics.Arcade.Sprite));

    this.controls = new Controls(this, 'topdown');
    this.hud = new Hud(this);
    this.messages = new MessageQueue(this);
    this.notification = new PlayerNotification(this);
    this.bubble = new SpeechBubble(this);
    // The shopkeeper talks from behind the counter; everything else answers from where you stand
    this.script = new PlaceScript(this, this.bubble, {
      defaultMs: 2800,
      position: (step) => {
        const { keeper } = INTERIORS[this.shop];
        return step.speaker === 'keeper' ? { ...keeper, minX: 56, maxX: 712 } : { x: this.player.x + 48, y: this.player.y - 6, minX: 56, maxX: 712 };
      },
    });
    autosave(this, { shop: this.shop });
    this.script.play(enterPlace(this, this.messages, this.shop));

    if (config.debug) this.physics.world.createDebugGraphic();
    this.cameras.main.fadeIn(300);
  }

  private placeProp(o: TiledObject, type: string) {
    const img = this.add.image(o.x!, o.y!, String(prop(o, 'spriteName'))).setOrigin(0.5, 1);
    img.setDepth(type === 'decor' ? 1 : type === 'flat' ? 2 : o.y!);
    if (o.name === 'clock') addClockHands(this, img.getTopLeft().x!, img.getTopLeft().y!, SHOP_CLOCK, img.depth + 0.1);
    const { x, y } = img.getCenter();
    const light = PROP_LIGHTS[o.name!] && this.night?.add({ ...PROP_LIGHTS[o.name!], x, y });
    if (o.name === 'neon_open' || o.name === 'neon_records') {
      // The sign has a loose connection, and the light on the wall goes with it
      const dip = { duration: 90, yoyo: true, repeat: -1, repeatDelay: 1800, hold: 60 };
      this.tweens.add({ targets: img, alpha: 0.7, ...dip });
      if (light) this.tweens.add({ targets: light, strength: light.strength * 0.4, ...dip });
    }
    if (o.name === 'disco_ball' && this.night) {
      for (let i = 0; i < SPARKS.count; i++) {
        this.sparks.push(this.night.add({ x: 0, y: 0, radius: SPARKS.radius, strength: SPARKS.strength, color: SPARKS.colors[i % SPARKS.colors.length] }));
      }
    }
  }

  // Spots of light sweep across the room, wrapping round behind the walls
  private turnDiscoBall(time: number) {
    const { w, h } = this.room;
    this.sparks.forEach((s, i) => {
      s.x = ((((i / SPARKS.count) * w * 1.4 + time * 0.045) % (w * 1.4)) - w * 0.2);
      s.y = h * (0.52 + 0.36 * Math.sin(i * 2.4 + time * 0.0002));
    });
  }

  update(time: number, delta: number) {
    this.controls.update();
    this.turnDiscoBall(time);
    this.player.setDepth(this.player.y + 96);
    this.updatePrompt();
    this.player.tick(this.controls);
    this.notification.follow(this.player.body);
    this.hud.update();
    runClock(this, this.player, delta);
  }

  private updatePrompt() {
    const feet = this.player.body;
    this.current =
      this.zones.find((z) => Phaser.Geom.Intersects.RectangleToRectangle(z.rect, new Phaser.Geom.Rectangle(feet.x, feet.y, feet.width, feet.height))) ??
      null;
    if (this.current && !this.leaving && !this.bubble.active) {
      const key = this.current.prompt;
      this.notification.show(key, localise(this, key));
    } else {
      this.notification.hide();
    }
  }

  private pickUp(sprite: Phaser.Physics.Arcade.Sprite) {
    playerState.inventory.push(sprite.name);
    playerState.looted.push(sprite.getData('place'));
    this.messages.show(localise(this, `inventory.${sprite.name}`), MessageType.SMALL);
    sprite.destroy();
    flow.changed();
  }

  // Action button near something. Returns true when it did something.
  private interact(): boolean {
    const zone = this.current;
    if (this.leaving || !zone || !this.controls.actionJustPressed) return false;

    if (zone.id === 'exit') {
      this.leaving = true;
      this.notification.hide();
      this.player.freeze();
      this.player.body.setVelocity(0, 0);
      this.cameras.main.fadeOut(400);
      this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Street', { district: 'neukoelln' }));
      return true;
    }
    const steps = flow.interact(this.shop, zone.id);
    if (!steps) return false;
    this.script.play(steps);
    return true;
  }
}
