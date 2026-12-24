---
name: extend-the-game
description: Add gameplay to Berghain2: a new scene or interior, NPC or interactable, marker behaviour, pickup, dialogue text, NPC conversation, mission, prompt, chapter step, or player state. Use for any code change under src/ that adds content or mechanics, as opposed to pure art or level layout.
---

# Extend the game

Read `CLAUDE.md` for the map of the code. These are the recurring recipes; follow the existing scenes as the model
(`StreetScene` for side-scrolling, `BuildingScene` for the top-down Späti, `UbahnScene` for entities with timers).

## Text and prompts

All player-facing strings live in `public/assets/localisation/data.json` under `en` (and `de`), looked up with
`localise(scene, 'dotted.key')` (keys are lowercased). What places say lives under `place.<place>.*`, interaction
prompts are shared verbs under `prompt.<verb>` (`prompt.talk`, `prompt.look`, ...), and the scenes' own labels (doors,
stairs, the train, talkers) stay under `interactable.*`. A missing key renders as the key itself, which is the sign
you forgot one; `npm run graph -- validate` warns about the ones graphs use.

## An interactable (anything you press the action button at)

Every location is a **place graph**, `content/places/<place>.graph.json` (`neukoelln`, `fhain`, `spati`, `dj`,
`ubahn`; design in `docs/content-graphs.md`, "Places"). Adding something to look at, pet, talk to or use is graph work,
not scene code:

1. Something for the scene to find: an interior zone in `art/scripts/build_<shop>_map.py` (`interact` with an `id`),
   a marker tile in a tile level (see `level-editor-workflow`), or any tile block (every placed copy counts).
2. A `place.interact` node whose `target` is how the scene names it (`src/graph/places.ts`): the zone id
   (`pfand`), the marker name (`cat`, `ticket`), `npc.<role>` for the OG street people, `door.<marker>` for doors
   that don't lead anywhere yet (`door.berghain`), `block.<name>` for tile blocks. `prompt` is the label's text key.
3. Its branches (`when` conditions, `do` effects) lead to `place.say` bubbles (`speaker` target, player or keeper;
   `ms`; `do` effects as it's said; `vars` shown in euros as `{name}`, `{money}` built in; `then` chains the next
   bubble), to a `place.talk` conversation or to a `place.inspect` close-up. Text: `place.<place>.<say node>`, `a|b` picks one at random;
   a line another place already says goes under `place.shared.<line>` and the node's `text` points at it.
4. `npm run graph -- validate` cross-checks the place against the levels in its `meta.maps` (every zone/marker
   handled, every target present), then `simulate 'interact <place> <target>'`.

A new kind of marker that needs a sprite (like the cat or the street people) still needs a few lines in the scene to
draw it; the scenes keep sprites, bubble positions, animations (the cop turning) and timing, and play whatever script
`flow.interact()` returns through `systems/place.ts`. Doors, stairs and the train are navigation and stay in the
scenes.

## A new interior scene

Model it on `BuildingScene` (the Späti and the record shop are both `Building` with a `shop` id): a generated map
(`art/scripts/build_<name>_map.py` listing props by foot position, collision rects and interaction zones), props
depth-sorted by their feet (`depth = y`), the player's hitbox reduced to the feet (`Player` mode `'inside'`), camera
centred on a small room. Add it to `INTERIORS`, preload its assets in `BootScene`, add the door marker behaviour in
`StreetScene.interact()`, and create its place graph (`npm run graph -- create place <shop>`, `meta.maps` = the map):
the welcome message is a `message()` effect on its `place.enter`, the shopkeeper speaks as `keeper`.

## A close-up you can inspect (look into a bin, open a drawer, read a pole)

The `Inspect` scene shows a `place.inspect` node's close-up over the paused scene (`src/systems/inspect.ts` is the
plumbing).

1. Art: add a function to `art/scripts/inspect_art.py` for the background (outline off, about 192x120 native) and
   one sprite per takeable item (`<art>_<item>`), wire them into the `inspect` pipeline and run it. `BootScene`
   preloads whatever the place graphs' inspect nodes name.
2. Graph: a `place.inspect` node with `art` and `spots` (hotspot rects in the background's native pixels; the
   validator checks they fit the PNG). A spot with `item` is drawn from its sprite at x, y and goes into the inventory
   when used (through the runtime, so missions hear about it); `when` hides a spot, `do` runs effects when it's used.
3. Opening it: connect a `place.interact` branch to it, e.g. `target` `block.bin_black_full` for every copy of that
   tile block on the street. Taken items are remembered per placement in `playerState.looted`
   (`street:<block>@<x>,<y>:<spot>`), so every copy keeps its own contents.
4. Text, under `place.<place>.<node>`: `title`, `intro`, and per spot `look`, plus `use` (junk; it falls back to
   `inspect.nothing`) or `take` (items). The item's pickup message is `inventory.<item>` as usual.

## Editing content graphs

Dialogue, missions, places, the story and the registry are edited through the graph tools, never by hand-editing the JSON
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
npm run graph -- simulate boot 'give cigarettes' 'give bottle' 'interact spati pfand' 'says +0.25'   # a place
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
4. The street spawns every talker that has a marker. Someone who is already part of the scenery (the bouncer, the DJ)
   needs no street sprite: lead a `place.interact` to a `place.talk` node with their id.

## A mission or a chapter step

Missions (`content/missions/<id>.graph.json`) and the chapters (`content/story/story.graph.json`) are machines:
`machine.step` nodes run `enter` effects and wait for an exit (`on` an event, `when` a condition, then `do` effects);
`machine.end` finishes them. The story starts itself; a mission starts from a `start(<id>)` effect, usually a dialogue
choice. Rule: dialogue does things, missions track things, the story sequences missions; they talk through events and
flags, never edges across files. Messages are `message(<key>, small|medium|large)`. Every step
needs a text `missions.<id>.<step>` (`missions.story.<step>`): it's the goal line in the HUD while it's at that step.

When something you interact with is the trigger (the train doors), the place graph emits the event from a `do`
(`emit(ubahn.board)`). Only when scene code itself is the trigger, list the event in the registry's `events` and
call `flow.emit('<event>')`; after code changes the inventory or money, call `flow.changed()` so `when` exits
re-check. Numbers the code and graphs share go in the registry's `constants`. Check everything with
`npm run graph -- validate` (zero errors) and `simulate`, then play it: `window.flow` and `playerState.missions` show
where things stand.

## State and progress

`systems/state.ts` is the single shared object (`health`, `inventory`, `flags`, `chapter`, `money`, `missions`,
`streetX`, `bottles`), and all of it is saved (`systems/save.ts`; raise its `VERSION` when the shape changes). The story graph sets `chapter`; don't set it from code. Scenes are recreated on every visit, so
initialise scene fields in `create()`, not in field initialisers. Pickups already taken are skipped by checking
`playerState.looted` when the scene is built.

## Physics notes

Arcade physics. Street gravity is 2500 (set in `main.ts`), indoor scenes override it to 0 per scene. Player body is
36x95 on the street and 30x18 at the feet indoors; static bodies from `staticGroup().create(...).refreshBody()`.
Tile collision: `physics.add.collider(player, level.solid)` where `level.solid` holds the layers flagged `collider`.

## Before you finish

`npm run build` (it also validates the graphs and runs `content/tests/`), then play-test (`playtest-in-browser`):
walk to the new thing and use it.
