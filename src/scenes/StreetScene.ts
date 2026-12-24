import * as Phaser from 'phaser';
import { config, Depth, MessageType } from '../config';
import { Hud } from '../objects/Hud';
import { Player } from '../objects/Player';
import { BLOCK_PREFIX, CLOSED_DOORS, markerTarget, NPC_ROLES } from '../graph/places';
import { addClocks, dawn, runClock } from '../systems/clock';
import { enterPlace, flow, onFlowEffect } from '../systems/content';
import { openTalk } from '../systems/dialogue';
import { Controls } from '../systems/input';
import { MessageQueue, PlayerNotification, SpeechBubble } from '../systems/messages';
import { NightLight } from '../systems/nightlight';
import { PlaceScript } from '../systems/place';
import { autosave } from '../systems/save';
import { playerState, resetPlayer, type District } from '../systems/state';
import { StreetLife } from '../systems/street';
import type { Cat } from '../systems/street/animals';
import { localise } from '../systems/text';
import { TileLevel } from '../systems/tilelevel';
import { Weather } from '../systems/weather';

// Each district is a street level (and a place graph, content/places/<district>); Friedrichshain is reached by U-Bahn
// and has the Berghain
const LEVEL_KEY: Record<District, string> = { neukoelln: 'street', fhain: 'fhain' };
// Markers that lead somewhere, with their prompt
const DOORS = ['door', 'djdoor', 'ubahn'] as const;

// The traffic light's phases: tile block, how long it shows, and the light it throws from which lamp
const AMPEL = [
  { block: 'ampel_red', ms: 6000, color: 0xff4d5e, lamp: 15 },
  { block: 'ampel_redamber', ms: 1200, color: 0xff8a4a, lamp: 27 },
  { block: 'ampel_green', ms: 6000, color: 0x5aff6e, lamp: 63 },
  { block: 'ampel_amber', ms: 2000, color: 0xffc23a, lamp: 39 },
];

interface Interactable {
  x: number;
  width: number;
  prompt: string; // text key
  door?: (typeof DOORS)[number];
  target?: string; // place.interact target (src/graph/places.ts)
  at?: Phaser.GameObjects.Sprite; // who answers for it, when it has a sprite
  loot?: string; // for close-ups: which copy of the object, so its contents are remembered
  bottle?: string; // an empty standing about, by its spot
  cat?: Cat; // walks about, and its spot with it
  talker?: string; // an NPC you can have a conversation with (systems/dialogue.ts)
}

// A street: Neukölln (public/assets/tilemaps/street.json) or Friedrichshain (fhain.json), both built in the
// Sprite Fusion editor or by art/scripts/build_*_map.py; marker tiles in the "markers" layer place the player,
// doors, NPCs...
export class StreetScene extends Phaser.Scene {
  private player!: Player;
  private controls!: Controls;
  private hud!: Hud;
  private messages!: MessageQueue;
  private notification!: PlayerNotification;
  private bubble!: SpeechBubble;
  private script!: PlaceScript;
  private morning!: Phaser.GameObjects.Graphics;
  weather!: Weather;
  life!: StreetLife;
  private interactables: Interactable[] = [];
  private talkers: Phaser.GameObjects.Sprite[] = [];
  private people: Phaser.GameObjects.Sprite[] = [];
  private inFrontOf: Interactable | null = null;
  private speaking: Interactable | null = null; // whose place script is playing
  private talking = false;
  private startX = 0;
  private district: District = 'neukoelln';

  constructor() {
    super('Street');
  }

  init(data: { district?: District }) {
    this.district = data?.district ?? 'neukoelln';
  }

  create() {
    const { width: W, height: H } = this.scale;
    const home = this.district === 'neukoelln';
    this.interactables = [];
    this.talkers = [];
    this.people = [];
    this.talking = false;
    this.speaking = null;

    // Sky: OG's gradient from black to a dark orange, fixed to the camera
    this.add
      .graphics()
      .fillGradientStyle(0x000000, 0x000000, 0x5e260a, 0x5e260a, 1)
      .fillRect(0, 0, W, H)
      .setScrollFactor(0)
      .setDepth(-1);
    // ...and the morning that comes up over it (systems/clock.ts)
    this.morning = this.add
      .graphics()
      .fillGradientStyle(0x2c3e6e, 0x2c3e6e, 0xf09a5c, 0xf09a5c, 1)
      .fillRect(0, 0, W, 560)
      .setScrollFactor(0)
      .setDepth(-1);

    const level = new TileLevel(this, LEVEL_KEY[this.district]);
    // The weather sets the light that is everywhere; lamps, windows and signs add theirs
    const night = NightLight.create(this, { ambient: [0.5, 0.5, 0.7], level });
    night?.addStreetLamps(level);
    addClocks(this, level);
    // Traffic lights run the German cycle: red, red+amber, green, amber (frames drawn by art/scripts/street_props.py)
    const ampeln = level.blocksNamed(AMPEL[0].block).map((b) => ({ top: b.y, light: night?.add({ x: b.x + 24, y: b.y, radius: 130, color: 0, strength: 0.75 }) }));
    let signal: number | undefined;
    level.animate(this, AMPEL, (i) => {
      signal = i;
      if (this.life) this.life.traffic.signal = i;
      for (const { top, light } of ampeln) if (light) Object.assign(light, { color: AMPEL[i].color, y: top + AMPEL[i].lamp });
    });
    // The Berghain: one bare lamp over the door, and what gets out through the windows moves with the kick drum.
    // Places in art pixels, see berghain() in art/scripts/fhain_art.py
    for (const { x, y } of level.blocksNamed('berghain')) {
      const at = (px: number, py: number) => ({ x: x + px * 3, y: y + py * 3 });
      night?.add({ ...at(218, 161), radius: 170, color: 0xfff0c8, strength: 1.1, cone: true });
      night?.add({ ...at(101, 92), radius: 330, color: 0x9a3fd0, strength: 0.55, flicker: 'beat' });
      night?.add({ ...at(206, 54), radius: 240, color: 0xd04a2c, strength: 0.4, flicker: 'beat' });
      night?.add({ ...at(281, 128), radius: 260, color: 0x5540c0, strength: 0.5, flicker: 'beat' });
    }
    this.physics.world.setBounds(0, 0, level.widthPx, level.heightPx + 200);
    this.cameras.main.setBounds(0, 0, level.widthPx, level.heightPx).setBackgroundColor(0x000000);

    // What the place graph handles here, and the label it puts on each (doors and talkers are the scene's own)
    const place = this.district;
    const prompts = new Map(flow.placeTargets(place).map((t) => [t.target, t.prompt]));
    const content = (target: string | null, i: Omit<Interactable, 'prompt' | 'target'>) => {
      if (target && prompts.has(target)) this.interactables.push({ ...i, target, prompt: prompts.get(target)! });
    };
    for (const door of DOORS) for (const m of level.markersNamed(door)) {
      this.interactables.push({ door, x: m.x, width: m.w, prompt: `interactable.object.${door}` });
    }
    for (const name of CLOSED_DOORS) for (const m of level.markersNamed(name)) content(markerTarget(name, []), { x: m.x, width: m.w });
    for (const role of NPC_ROLES) {
      for (const m of level.markersNamed(role)) {
        const npc = this.add
          .sprite(m.x + m.w / 2 - 48, m.y - 96, 'npc', NPC_ROLES.indexOf(role))
          .setOrigin(0, 0)
          .setDepth(Depth.NPC)
          .setName(role);
        this.people.push(npc);
        content(markerTarget(role, []), { x: npc.x - 50, width: npc.width + 50, at: npc });
      }
    }
    // NPCs with a whole conversation: they glance around now and then while they wait
    for (const talker of flow.dialogueNpcs()) {
      for (const m of level.markersNamed(talker)) {
        const npc = this.add.sprite(m.x + m.w / 2 - 48, m.y - 96, `npc_${talker}`, 0).setOrigin(0, 0).setDepth(Depth.NPC);
        this.time.addEvent({
          delay: 2600,
          loop: true,
          callback: () => {
            npc.setFrame(1);
            this.time.delayedCall(900, () => npc.setFrame(0));
          },
        });
        this.talkers.push(npc);
        this.people.push(npc);
        this.interactables.push({ x: npc.x - 50, width: npc.width + 50, at: npc, talker, prompt: `interactable.npc.${talker}.action` });
      }
    }
    // Any copy of a tile block a place.interact targets (block.<name>): no marker needed
    for (const target of prompts.keys()) {
      if (!target.startsWith(BLOCK_PREFIX)) continue;
      const block = target.slice(BLOCK_PREFIX.length);
      for (const b of level.blocksNamed(block)) content(target, { x: b.x, width: b.w, loot: `street:${block}@${b.tx},${b.ty}` });
    }
    const start = level.markersNamed('start')[0];
    this.startX = (start ? start.x + start.w / 2 : 150) - 48;
    const spawnY = (start ? start.y : level.heightPx - 96) - 96 - 4;
    // Friedrichshain is only reached by U-Bahn, and its start marker is at the top of the stairs
    this.player = new Player(this, home ? (playerState.streetX ?? this.startX) : this.startX, spawnY, 'jump');
    this.player.onAction = () => this.interact();
    this.physics.add.collider(this.player, level.solid);

    // Burning bins hurt when you stand on them
    for (const m of level.markersNamed('fire')) {
      const bin = this.physics.add.staticSprite(m.x + 12, m.y - 48, 'fire_bin').setOrigin(0, 0).setDepth(Depth.HAZARD);
      bin.refreshBody();
      (bin.body as Phaser.Physics.Arcade.StaticBody).setSize(22, 33, false).setOffset(1, 15);
      bin.play('burn');
      night?.add({ x: m.x + 24, y: m.y - 40, radius: 210, color: 0xff8a2c, strength: 1.3, flicker: 'fire' });
      this.physics.add.collider(this.player, bin, () => {
        if (this.player.body.touching.down) playerState.health -= 2;
      });
    }

    this.cameras.main.startFollow(this.player, true, 0.12, 0, -48, 0).setDeadzone(W / 3, H);

    this.controls = new Controls(this, 'normal');
    this.hud = new Hud(this);
    this.messages = new MessageQueue(this);
    this.notification = new PlayerNotification(this);
    this.bubble = new SpeechBubble(this);
    this.script = new PlaceScript(this, this.bubble, {
      defaultMs: 2600,
      position: (step) => {
        const t = this.speaking;
        if (step.speaker === 'player') return this.above(this.player);
        if (t?.at) return this.above(t.at);
        return { x: (t ? t.x + t.width / 2 : this.player.x) + 60, y: this.player.y - 10 };
      },
      // The cop turns to face you when he answers
      onSay: (step) => {
        if (step.speaker !== 'player' && this.speaking?.at?.name === 'cop') this.speaking.at.setFrame(3);
      },
      onDone: () => {
        if (!this.talking) return;
        this.talking = false;
        this.player.mode = 'ground';
      },
    });
    this.weather = new Weather(this, level, this.messages, night);
    night?.follow(this.player);
    for (const who of this.people) night?.addCharacter(who);

    this.life = new StreetLife({ scene: this, level, night, weather: this.weather, player: this.player, ground: Math.min(...level.groundLine()) });
    if (signal !== undefined) this.life.traffic.signal = signal;
    for (const { marker, sprite } of this.life.regulars.groups) content(markerTarget(marker, []), { x: sprite.x - 70, width: 140, at: sprite });
    // Last in line, so it never steals the prompt from a door or a person it happens to sit next to
    for (const m of level.markersNamed('cat')) {
      const cat = this.life.addCat(m.x + m.w / 2);
      content(markerTarget('cat', []), { x: cat.sprite.x - 50, width: 100, at: cat.sprite, cat });
    }

    // Empties go behind even the cat, for the same reason
    for (const { id, sprite } of this.life.bottles.spots) content('bottle', { x: sprite.x - 36, width: 72, at: sprite, bottle: id });

    // The bouncer nodded: once the conversation closes, you walk in
    let expected = false;
    onFlowEffect(this, (e) => {
      if (e.fn === 'emit' && e.id === 'berghain.entered') expected = true;
    });
    const resumed = () => expected && this.enterClub();
    this.events.on(Phaser.Scenes.Events.RESUME, resumed);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.events.off(Phaser.Scenes.Events.RESUME, resumed));
    autosave(this, { district: this.district });

    if (playerState.night > 1 && playerState.time === 0) this.messages.show(localise(this, 'clock.night').replace('{n}', String(playerState.night)), MessageType.LARGE);
    // The place's arrival messages (welcome and level name), then the story's first chapter waiting to be shown
    this.script.play(enterPlace(this, this.messages, place));

    if (config.debug) this.physics.world.createDebugGraphic();
    this.cameras.main.fadeIn(300);
  }

  update(_time: number, delta: number) {
    this.controls.update();
    this.updateInteractionPrompt();
    this.player.tick(this.controls);
    this.morning.setAlpha(dawn());
    this.weather.update(delta);
    this.life.update(delta);
    if (this.district === 'neukoelln' && this.player.alpha === 1) playerState.streetX = this.player.x; // a saved game continues here
    // Talkers are drawn facing left; they keep an eye on you
    for (const npc of this.talkers) npc.setFlipX(this.player.x > npc.x);
    this.notification.follow(this.player.body);

    if (this.player.body.y > this.scale.height + 100) playerState.health = 0;
    if (playerState.health <= 0 && playerState.isAlive) this.die();
    this.hud.update();
    runClock(this, this.player, delta);
  }

  // OG player_ground.checkForInteractionWithBackdropObject
  private updateInteractionPrompt() {
    const x = this.player.body.center.x;
    for (const o of this.interactables) if (o.cat) Object.assign(o, { x: o.cat.sprite.x - 50, width: o.cat.busy ? 0 : 100 });
    this.inFrontOf = this.interactables.find((o) => x > o.x + 5 && x < o.x + o.width - 5 && o.at?.visible !== false) ?? null;
    if (this.talking || this.bubble.active) return;
    if (this.inFrontOf) {
      const key = this.inFrontOf.prompt;
      this.notification.show(key, localise(this, key));
    } else {
      this.notification.hide();
    }
  }

  // Where a speech bubble over a sprite goes
  private above(who: Phaser.GameObjects.Sprite) {
    return { x: who.x + who.displayWidth * (who.originX === 0.5 ? 0 : 0.5), y: who.y - (who.originY === 1 ? who.displayHeight : 0) - 6 };
  }

  // OG player_interact_with_backdrop command
  private interact(): boolean {
    const target = this.inFrontOf;
    if (!target || !this.controls.actionJustPressed || this.player.mode !== 'ground') return false;
    this.notification.hide();
    const p = this.player;

    if (target.door) {
      const ubahn = target.door === 'ubahn';
      p.freeze();
      p.play(ubahn ? 'walk_down' : 'go_inside');
      if (this.district === 'neukoelln') playerState.streetX = p.x;
      this.tweens.add({
        targets: p,
        alpha: 0,
        x: ubahn ? p.x + 20 : p.x,
        delay: 250,
        duration: 500,
        onComplete: () =>
          ubahn
            ? this.scene.start('Ubahn', { station: this.district })
            : this.scene.start('Building', { shop: target.door === 'djdoor' ? 'dj' : 'spati' }),
      });
      return true;
    }

    if (target.talker) {
      openTalk(this, target.talker);
      return true;
    }

    // Everything else is the place graph's: bubbles to play, maybe a close-up to open
    const steps = target.target ? flow.interact(this.district, target.target) : null;
    if (!steps) return false;
    this.speaking = target;
    target.cat?.pet();
    if (target.bottle) this.life.bottles.take(target.bottle);
    // When you say something yourself you stop and talk until the exchange is over
    if (steps.some((s) => s.kind === 'say' && s.speaker === 'player')) {
      p.freeze();
      p.setFrame(40);
      this.talking = true;
    }
    this.script.play(steps, target.loot);
    return true;
  }

  private enterClub() {
    const p = this.player;
    p.freeze();
    p.play('go_inside');
    this.tweens.add({ targets: p, alpha: 0, delay: 250, duration: 500 });
    this.cameras.main.fadeOut(1200);
    this.cameras.main.once('camerafadeoutcomplete', () => this.scene.start('Club'));
  }

  // OG player_death_command
  private die() {
    playerState.isAlive = false;
    this.messages.show(localise(this, 'game.over'), MessageType.MEDIUM);
    this.player.freeze();
    this.tweens.add({
      targets: this.player,
      alpha: 0,
      duration: 250,
      onComplete: () => {
        this.player.body.reset(this.startX, 0);
        this.player.mode = 'jump';
        resetPlayer();
        this.tweens.add({ targets: this.player, alpha: 1, delay: 250, duration: 500 });
      },
    });
  }
}
