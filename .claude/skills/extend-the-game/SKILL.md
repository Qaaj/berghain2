---
name: extend-the-game
description: Add gameplay to Berghain2: a new scene or interior, NPC or interactable, marker behaviour, pickup, dialogue text, NPC conversation, mission, prompt, chapter step, or player state. Use for any code change under src/ that adds content or mechanics, as opposed to pure art or level layout.
---

# Extend the game

Read `CLAUDE.md` for the map of the code. These are the recurring recipes; follow the existing scenes as the model
(`StreetScene` for side-scrolling, `BuildingScene` for the top-down Späti, `UbahnScene` for entities with timers).

## Text and prompts

All player-facing strings live in `public/assets/localisation/data.json` under `en` (and `de`), looked up with
`localise(scene, 'dotted.key')` (keys are lowercased). Interaction prompts use
`interactable.object.<id>` (Späti), `interactable.ubahn.<type>` (station), `interactable.npc.<role>.action` (NPCs).
A missing key renders as the key itself, which is the sign you forgot one.

## An interactable in a tile level

1. Art: add a marker tile (see `level-editor-workflow`) or reuse one.
2. Scene: `for (const m of level.markersNamed('thing'))` push `{type: 'object.thing', x: m.x, width: m.w}` onto the
   scene's interactable list; the scene's prompt loop shows `interactable.object.thing`.
3. Handle `type` in the scene's `interact()` (called when the action key is pressed while standing in the zone).
4. Replies use `SpeechBubble` (`this.bubble.say(text, x, y, ms)`); the prompt loop must skip while
   `bubble.active`, otherwise the prompt overwrites the reply on the next frame.

## A new interior scene

Model it on `BuildingScene`: a generated map (`art/scripts/build_<name>_map.py` listing props by foot position,
collision rects and interaction zones), props depth-sorted by their feet (`depth = y`), the player's hitbox reduced
to the feet (`Player` mode `'inside'`), camera centred on a small room. Register the scene in `src/main.ts`,
preload its assets in `BootScene`, and add the door marker behaviour in `StreetScene.interact()`.

## A close-up you can inspect (look into a bin, open a drawer, read a pole)

The `Inspect` scene shows a close-up over the paused scene; `src/systems/inspect.ts` holds the data.

1. Art: add a function to `art/scripts/inspect_art.py` for the background (outline off, about 192x120 native) and
   one sprite per takeable item (`<view>_<item>`), register them in `VIEWS`, run
   `python3 art/scripts/inspect_art.py <view>`, and add the names to `INSPECT_ART`.
2. Data: add an `INSPECT_VIEWS` entry with hotspot rects in the background's native pixels. A spot with `item` is
   drawn from its sprite at x, y and goes into the inventory when used; the others are only looked at.
3. Opening it: on the street, map a tile block to the view in `INSPECT_BLOCKS` (every placed copy works, no marker
   needed). Anywhere else, call `openInspect(this, view, place)` from the scene's `interact()`, e.g. for a Späti
   interaction zone. `place` must be unique per copy (`'<scene>:<what>@<where>'`): taken items are remembered in
   `playerState.looted` as `<place>:<spot>`.
4. Text, under `inspect.<view>`: `prompt`, `title`, `intro`, and per spot `look`, plus `use` (junk; it falls back
   to `inspect.nothing`) or `take` (items). The item's pickup message is `inventory.<item>` as usual.

## Editing content graphs

Dialogue, missions, the story and the registry are edited through the graph tools, never by hand-editing the JSON
when an op exists: the `berghain-graph` MCP server when it's connected (`get_graph`, `add_node`, `connect`,
`set_param`, `set_text`, `update_registry`, `node_types` for the vocabulary and expression functions), otherwise the
same ops on the CLI:

```bash
npm run graph -- show jule                                   # readable outline with the current text
npm run graph -- node add jule dialogue.line --id late
npm run graph -- set jule ask 'choices[why].when' '!flag(jule.asked_why)'
npm run graph -- connect jule ask.choice:why why
npm run graph -- text set talk.jule.late.line "It's late."
npm run graph -- validate && npm run graph -- simulate boot 'talk jule: sure, deal, take' 'give weed' 'talk jule: give'
```

Simulate every path you touched before opening the browser, and add a `content/tests/<name>.scenario.json` for a new
errand or chapter (initial `state`, `steps`, `expect`ed final state); `npm run build` runs them.

## An NPC you can have a conversation with

Talkers open the `Talk` overlay (`src/scenes/TalkScene.ts`): their close-up on top, their line typed out under it,
and your answers to pick from. The conversation is a dialogue graph, `content/dialogue/<npc>.graph.json` (the dealer
sells things; Jule sends you on an errand and pays you). Read `docs/content-graphs.md` for the node types and the
expression language.

1. Art: in `art/scripts/npc_art.py` a street sprite `public/assets/npc/<npc>.png` (96x96 frames: 0 idle, 1 glancing
   around) and a close-up `public/assets/talk/<npc>.png` (192x120 native, like an inspect view). Add a
   `marker_<npc>` tile to the street kit and place it in the level.
2. Graph: add the npc to `content/registry.json`, then a dialogue graph (copy `jule.graph.json`). The
   `dialogue.start` node's branches pick the opening line (`flag(<npc>.met)`, `active(<mission>)`, ...); each
   `dialogue.line` has `choices` whose edges lead on (no edge ends the talk). A choice can be offered only `when` a
   condition holds, cost a `price` (`price(weed)`; short of money goes to `meta.broke`), and `do` effects:
   `give`/`take` an item, `pay(n)` you (text `talk.<npc>.paid`), `set` a flag, `start` a mission, `emit` an event. A
   line without choices is the NPC's last word. Items for sale get a `price` and an `icon` in the registry. Keep node
   and choice ids stable (the text keys use them) and lay out `pos` left to right in ~340px columns.
3. Text, under `talk.<npc>`: `name`, and per node `line` (`a|b` picks one at random, `{money}` is the wallet) plus one
   key per choice id. The prompt is `interactable.npc.<npc>.action`; given items say `inventory.<item>`.
4. The street spawns every talker that has a marker. Anywhere else, call `openTalk(this, '<npc>')` from `interact()`.

## A mission or a chapter step

Missions (`content/missions/<id>.graph.json`) and the chapters (`content/story/story.graph.json`) are machines:
`machine.step` nodes run `enter` effects and wait for an exit (`on` an event, `when` a condition, then `do` effects);
`machine.end` finishes them. The story starts itself; a mission starts from a `start(<id>)` effect, usually a dialogue
choice. Rule: dialogue does things, missions track things, the story sequences missions; they talk through events and
flags, never edges across files. Messages are `message(<key>, small|medium|large)`, text under
`missions.<id>.<step>` or `levels.level1.chapterN`.

When the game itself is the trigger (a machine, a door), list the event in the registry's `events` and call
`flow.emit('<event>')` from the scene; after code changes the inventory or money, call `flow.changed()` so `when`
exits re-check. Numbers the code and graphs share go in the registry's `constants`. Check everything with
`npm run graph -- validate` (zero errors) and `simulate`, then play it: `window.flow` and `playerState.missions` show
where things stand.

## State and progress

`systems/state.ts` is the single shared object (`health`, `inventory`, `flags`, `chapter`, `money`, `missions`,
`streetX`). The story graph sets `chapter`; don't set it from code. Scenes are recreated on every visit, so
initialise scene fields in `create()`, not in field initialisers. Pickups already taken are skipped by checking
`playerState.looted` when the scene is built.

## Physics notes

Arcade physics. Street gravity is 2500 (set in `main.ts`), indoor scenes override it to 0 per scene. Player body is
36x95 on the street and 30x18 at the feet indoors; static bodies from `staticGroup().create(...).refreshBody()`.
Tile collision: `physics.add.collider(player, level.solid)` where `level.solid` holds the layers flagged `collider`.

## Before you finish

`npm run build` (it also validates the graphs and runs `content/tests/`), then play-test (`playtest-in-browser`):
walk to the new thing and use it.
