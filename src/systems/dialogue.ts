import * as Phaser from 'phaser';
import { flow } from './content';
import { openOverlay } from './overlay';

// Branching conversations with NPCs, shown in the Talk overlay (scenes/TalkScene.ts) over a close-up of whoever you
// talk to. Each conversation is a dialogue graph, content/dialogue/<npc>.graph.json (docs/content-graphs.md), run by
// the flow runtime (systems/content.ts). Text is localised under talk.<npc>:
//   talk.<npc>.name                the NPC's name, shown over the close-up
//   talk.<npc>.<node>.line         what they say; "a|b|c" picks one at random, {money} is your wallet
//   talk.<npc>.<node>.<choice id>  what you answer
//   talk.<npc>.paid                shown when they hand you money ({money}), for NPCs whose choices pay()
// To add a talking NPC: art in art/scripts/npc_art.py (street sprite npc/<npc>.png, close-up talk/<npc>.png), the
// npc in content/registry.json, a dialogue graph, a marker_<npc> tile on the street, and the text.

export function preloadTalkArt(scene: Phaser.Scene) {
  for (const npc of flow.dialogueNpcs()) {
    scene.load.spritesheet(`npc_${npc}`, `npc/${npc}.png`, { frameWidth: 96, frameHeight: 96 });
    scene.load.image(`talk_${npc}`, `talk/${npc}.png`);
  }
  // Things you can buy in a conversation get a HUD icon (pickups/pickup_<item>.png)
  for (const [item, def] of Object.entries(flow.registry.items)) {
    if (def.price !== undefined) scene.load.image(`pickup_${item}`, def.icon ?? `pickups/pickup_${item}.png`);
  }
}

// Opens the conversation with `npc` over the calling scene, which pauses until you walk away
export function openTalk(scene: Phaser.Scene, npc: string) {
  openOverlay(scene, 'Talk', { npc });
}
