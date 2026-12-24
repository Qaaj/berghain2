import * as Phaser from 'phaser';
import type { PlaceStep } from '../graph/types';
import { sayText } from './content';
import { openTalk } from './dialogue';
import { openInspect } from './inspect';
import type { SpeechBubble } from './messages';

type Say = Extract<PlaceStep, { kind: 'say' }>;

const GAP_MS = 100; // between one bubble ending and the next starting
const DONE_MS = 200; // after the last bubble, before the scene gets the player back

export interface ScriptStage {
  // Where a bubble goes (the scene knows where the player, the target and the shopkeeper are)
  position(step: Say): { x: number; y: number; minX?: number; maxX?: number };
  defaultMs: number;
  here?: () => string[];
  onSay?(step: Say): void; // presentation hooks: a frame change when the target answers
  onDone?(): void;
}

// Plays what a place graph returns (FlowRuntime.enter / interact) in a scene: speech bubbles one after another, then
// a close-up or a conversation if the script ends in one. The effects already happened in the runtime; this is only timing and
// presentation, so every location scene plays scripts the same way.
export class PlaceScript {
  private timer: Phaser.Time.TimerEvent | null = null;
  private running = false;

  constructor(
    private scene: Phaser.Scene,
    private bubble: SpeechBubble,
    private stage: ScriptStage,
  ) {}

  get busy() {
    return this.running;
  }

  // `loot` names the placement a close-up opens on (e.g. "street:bin_black_full@30,11"), so what you take stays taken
  play(steps: PlaceStep[], loot?: string) {
    this.stop();
    if (!steps.length) return;
    this.running = true;
    this.next(steps, 0, loot);
  }

  stop() {
    this.timer?.remove();
    this.timer = null;
    this.running = false;
  }

  private next(steps: PlaceStep[], i: number, loot?: string) {
    const step = steps[i];
    if (!step) return this.finish();
    if (step.kind === 'inspect') {
      this.finish();
      openInspect(this.scene, step, loot ?? `${step.place}:${step.node}`, this.stage.here?.() ?? []);
      return;
    }
    if (step.kind === 'talk') {
      this.finish();
      openTalk(this.scene, step.npc);
      return;
    }
    const ms = step.ms ?? this.stage.defaultMs;
    const at = this.stage.position(step);
    this.stage.onSay?.(step);
    this.bubble.say(sayText(this.scene, step), at.x, at.y, ms, at.minX, at.maxX);
    this.timer = this.scene.time.delayedCall(ms + (steps[i + 1] ? GAP_MS : DONE_MS), () => this.next(steps, i + 1, loot));
  }

  private finish() {
    this.timer = null;
    if (!this.running) return;
    this.running = false;
    this.stage.onDone?.();
  }
}
