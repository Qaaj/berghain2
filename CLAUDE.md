# Berghain2

A pixel-art side-scroller set in Neukölln (Berlin), rebuilt in **Phaser 4 + TypeScript + Vite**. The 2015 original
(Phaser 2 + Soma.js) lives untouched in `OG/` as a reference: read it, never edit it.

The goal is to get into the Berghain in one night: collect bottles for Pfand and buy cigarettes at the Späti → hear on
the plaza where everybody is → buy a night ticket and get refused at the door → win the record shop DJ's word by getting
his dub plate back from the people at the fire → get past the bouncer with empty pockets → the ending (`Club`).

## Commands

```bash
npm install            # once
npm run dev            # http://localhost:5173 (Vite)
npm run build          # typecheck + graph validate + content/tests scenarios + production build; run before committing
npm run doctor         # checks Node, Pillow, Aseprite, pixel-plugin, Sprite Fusion
npm run art            # evaluate every asset pipeline (content/pipelines): PNGs + .aseprite copies via pixel-mcp
npm run graph -- validate              # check every content graph; `npm run graph` alone lists every command
npm run graph -- show jule             # readable outline of a graph (node add/update/remove, connect, set, text set, …)
npm run graph -- simulate boot 'talk jule: sure, deal, take'   # run a flow scenario; `graph -- test` runs content/tests
npm run graph -- simulate 'interact spati pfand' 'enter ubahn: fhain, arriving'    # what a place plays
npm run graph-mcp-check                # end-to-end check of the MCP server (tools/graph/mcp.ts)
npm run maps           # only the pipelines that build levels (streets, U-Bahn stations, Späti, record shop)
npm run import-map -- street ~/Downloads/map.zip   # keep a Sprite Fusion export in art/maps/ and pick it (or: fhain, ubahn, ubahn_fhain)
```

## How it fits together

- `src/scenes/` — `Boot` (preload, title, continue or new game) → `Street` ⇄ `Building` (Späti, record shop) and `Street` ⇄ `Ubahn`.
  `Inspect` is an overlay over any of them: the close-up of something you look into (the street container), with
  hotspots to read or take items from (`place.inspect` nodes; `src/systems/inspect.ts` is the plumbing). `Talk` is the
  same kind of overlay for NPCs you can have a branching conversation with (buy things, get remembered): on the
  Neukölln street the dealer, and Jule, who fronts you a tenner to buy her weed from him and tips you a fiver when you
  bring it back; the DJ and the bouncer are part of the scenery, and a `place.talk` node opens theirs. `Club` is the
  ending: it plays the lines of the `berghain` place over a dance floor and goes back to the title. `Morning` is the
  overlay at 06:00 when you're not in yet: sleep and try again (`nextNight()` in `systems/state.ts`), or the title.
- `systems/clock.ts` is the night's clock: 22:00 to 06:00, two seconds a minute, `playerState.time` in minutes since
  22:00. Scenes you walk around in call `runClock()`; under `Talk` and `Inspect` it stands still. A graph takes time
  with `pass(minutes)` (a train ride costs `const(ride_minutes)`) and reads it as `time`. From 05:00 `dawn()` brings
  the morning up (sky in `Street`, light in `weather.ts`). Clocks in the art have no hands: `addClocks()` draws them on
  the `normaluhr` and `clock` blocks, so they're always right.
- `systems/save.ts` keeps one saved game (all of `playerState` and which scene you're in) in local storage; scenes call
  `autosave()` when they start. Raise its `VERSION` when `playerState` changes shape; a save whose missions no longer fit
  the graphs is ignored.
- Story, missions, conversations and places are JSON graphs under `content/` (`story/`, `missions/`, `dialogue/<npc>`,
  `places/<place>`, plus `registry.json` for items with prices, NPCs, game events and constants), interpreted at
  runtime by `src/graph/` (design: `docs/content-graphs.md`). `systems/content.ts` runs them over `playerState` as one
  `flow`: game code calls `flow.changed()` after it touches the inventory or wallet; graph messages show in the scene
  in front. Editing a graph hot-swaps it in `npm run dev` without losing state.
- Every location has a place graph (`neukoelln`, `fhain`, `spati`, `dj`, `ubahn` for both platforms): its arrival
  messages and what every interactable says and does (the Pfand machine pays for all your bottles, the record bin
  shows a price, the street people answer). Scenes only find interactables (zones, markers, blocks; naming in
  `src/graph/places.ts`), ask `flow.interact(place, target)` and play the bubbles (`systems/place.ts`); doors, stairs
  and the train stay scene code. No player-facing content branches in scenes.
  `Street` takes `{district: 'neukoelln' | 'fhain'}` and `Ubahn` takes `{station, arriving}`: boarding the train
  (the place graph wants a ticket first, then emits `ubahn.board`) plays a ride inside the carriage and arrives at the other station (Neukölln U7 ⇄ Friedrichshain U5), whose
  stairs lead up to that district's street. Friedrichshain has the Berghain (door marker `berghain`: the bouncer's conversation emits `berghain.entered`).
- `src/systems/tilelevel.ts` loads levels made in the **Sprite Fusion tilemap editor**: layer names decide
  behaviour (`far` half-speed parallax, `ground` etc. with the `collider` flag are solid, `markers` spawn entities,
  `front*` draws over the player). See `art/EDITOR.md`.
- `src/systems/nightlight.ts` lights every scene: what's drawn below `Depth.LIGHT` is captured and redrawn by one shader
  that dims it to the scene's `ambient` and adds light, wet reflections and haze; HUD, prompts and bubbles are above it
  and stay as drawn. So draw art at full brightness, and never tint the screen for darkness: change `ambient` (the
  weather does, `NIGHT` in `weather.ts`). Tile levels light themselves from their kit's **glow sheet** (which pixels
  shine, `art/scripts/glow_art.py`; `systems/levelglow.ts` spreads it over the level); things that move or flicker are
  `night.add({...})` lights in the scene, and `night.addCharacter(sprite)` lights a character: slightly brighter than
  the walls, with the side facing a lamp catching its light, always inside the silhouette (no outlines). It needs
  WebGL; without it `NightLight.create` returns null and the game is just evenly lit.
- `src/systems/street/` is what goes on in both streets by itself: passers-by (umbrellas when it rains, into doors; people
  only ever appear outside the view), cars that stop for the traffic light, cyclists, pigeons at the litter, a rat between the bins, the cat that
  follows you once petted, the plaza's regulars (busker, drinkers, ping-pong, people at the fire; `regulars.ts`, markers
  of the same name; most go home when it rains), empty bottles to collect (`bottles.ts`, `bottle` markers; a new one
  turns up some time after you take one), windows that switch on and off, steam, the Döner spit. It is scenery: no missions,
  nothing that blocks or hurts, and what the regulars and the cat say is in the place graph. It places itself from the level's tile blocks and markers, so level changes need no
  code. A sprite given to `night.addCharacter` or a light from `night.add` that goes away before the scene does must be
  taken back with `removeCharacter` / `remove`.
- `src/objects/Player.ts` — ground/jump/inside/zombie states. `Hud` (its goal lines are the text of the step the story
  and each open mission are at, `missions.<id>.<step>`), `systems/messages.ts` (title messages, prompts,
  speech bubbles), `systems/input.ts`, `systems/text.ts` (localisation from `public/assets/localisation/data.json`),
  `systems/state.ts` (shared player state, including `missions`: where the story and each mission are).
- The Späti interior (`Building`) is laid out by `art/scripts/build_spati_map.py` (props by foot position,
  collision rects, interaction zones the place graph answers), run by the `spati` pipeline with the props wired in.
  The train in `Ubahn` is an entity that cycles arrive → open → leave.
- Everything is drawn at a native 16px grid and scaled **3x** (the player sprite is 96px = 32 native). The game is a
  fixed 1280×720, 15 tiles (48px each) tall.

## Editing content (agents)

Graphs, their text and the registry are edited through the graph tools, not by hand-editing JSON when an op exists:
the `berghain-graph` MCP server (`.mcp.json`, `tools/graph/mcp.ts`: `get_graph`, `add_node`, `connect`, `set_param`,
`set_text`, `validate`, `simulate`, `run_pipeline`, `get_node_output`, `node_types`, …) when it's connected, otherwise
the same ops on `npm run graph`. Both write through `tools/graph/io.ts`, so formatting stays stable and an open editor
(`/editor` in `npm run dev`) live-merges the change. Simulate story, mission and dialogue changes before testing them
in the browser, and add a `content/tests/*.scenario.json` for a new path. `regenerate` (model calls) costs money:
show the estimate and get a yes first.

## The art pipeline (do not hand-edit generated files)

Art is code, and every asset file is owned by exactly one node in a **pipeline graph** (`content/pipelines/*.graph.json`,
`docs/content-graphs.md`). `art/scripts/*_art.py` draw sprites with a tiny toolkit (`spriteart.py`: rects, character
grids, 3x5 font) as side-effect-free functions; a pipeline's `source.python` node calls one, and its `out.asset` node
writes the shipped PNG (Pillow, 3x) and an editable `.aseprite` in `art/` through pixel-plugin's `pixel-mcp`
(`--no-aseprite` skips that step). The evaluator (`tools/graph/pipeline/`, Python side `art/scripts/pipeline_worker.py`)
caches every node in `.graph-cache/`, so only what changed re-runs, and leaves output files alone when their pixels
didn't change. Pipelines can also start from an image model (`source.llm_image`, providers in `tools/graph/providers/`,
keys in `.env.local`): those nodes only call the provider on `--regenerate`, and a picked variant is pinned into
`art/generated/` before anything may ship it. Hand-drawn art stays an editable `.aseprite` read by `source.aseprite`;
the 2015 art ships as it is from `art/source/og/`; levels are `source.level` nodes (a `build_*_map.py` builder) in the
kit's pipeline, so tile changes re-run them, picked against Sprite Fusion imports (`source.sprite_fusion`, zips in
`art/maps/`). `npm run graph -- validate` (part of the build) errors on any file under `public/assets/` (except
localisation) or `art/tilesets/` that no pipeline owns.

| Generated | By | Don't edit by hand |
|---|---|---|
| `art/tilesets/*` (kits, catalogs, `*_guide.png`), `art/*.aseprite` | pipelines `street`, `fhain`, `ubahn` (both stations, themed), `spati`, `dj`, `inspect` over `street_art.py`, `fhain_art.py`, `ubahn_art.py`, `spati_art.py`, `dj_art.py`, `inspect_art.py` | the PNG/JSON; change the script or graph (or the `.aseprite` and accept a regenerate will overwrite it); `art/pickup_{bottle,cigarettes}.aseprite` and `art/spati_fridge.aseprite` are hand-drawn sources: edit those |
| `public/assets/building/spati/*`, `public/assets/ubahn/*`, `public/assets/inspect/*` | same | |
| `public/assets/npc/{dealer,jule}.png`, `public/assets/talk/{dealer,jule,bouncer,dj}.png`, `public/assets/pickups/pickup_{weed,ketamine,cocaine,heroin,poppers,ticket,dubplate}.png`, `art/npc_*.aseprite` | pipeline `npc` over `npc_art.py` (the dealer, Jule, what he sells) and `club_art.py` (the bouncer and the DJ, the ticket, the dub plate) | the PNGs |
| `public/assets/street/*`, `art/street_*.aseprite` | pipeline `street_life` over `street_life_art.py` (sheets of equal frames facing right; frame order must match `src/systems/street/`) | the PNGs |
| `public/assets/pickups/pickup_{bottle,cigarettes}.png`, `public/assets/building/inside/spati_fridge.png` | pipelines `npc`, `spati` from the hand-drawn `.aseprite` | the PNGs |
| `public/assets/{punker,npc,fire_bin,logo}.png`, `public/assets/fonts/*` | pipeline `og` from `art/source/og/` | the copies |
| `public/assets/tilemaps/*_glow.png` | the kit's pipeline over `glow_art.py`: which pixels of the kit shine, and how | the PNG; add a rule to `glow_art.py` |
| `public/assets/tilemaps/*.json`, `*_sheet.png`, `*_catalog.json` | the kit's pipeline: `build_*_map.py` (`source.level`) or an `art/maps/*.zip` import, behind a pick | |

Rules of thumb: reuse the shared palette in `spriteart.P` (OG colours first), keep tile-kit blocks aligned to the 16px
grid, look at `art/tilesets/<kit>_guide.png` (or `npm run graph -- output <pipeline> <node>`), and view PNGs before
declaring them done.
pixel-mcp quirk: after `draw_rectangle` makes a cel at an offset, later `draw_pixels` calls land offset; the toolkit
and the pipeline worker only use `draw_pixels` (first batch includes the canvas corners) so they never hit this.

## Testing

No unit tests; flow scenarios in `content/tests/` run in the build, everything else is verified in the browser. In `npm run dev` the page exposes `game`, `playerState` and
`hold(code, keyCode, ms)` (presses a key). Teleport with `player.body.reset(spriteX, spriteY)` (sprite top-left, not
body). The preview pane throttles the game loop until something takes a screenshot, so interleave screenshots with
scripted waits. See the `playtest-in-browser` skill.

## Conventions

- TypeScript strict, no unused locals/params (the build fails on them). Match the surrounding style; comments
  explain why, not what.
- Text shown to players goes in `public/assets/localisation/data.json` (keys are lowercase dotted paths): graph text
  under `talk.<npc>`, `missions.<id>`, `place.<place>`; interaction labels under `prompt.<verb>`.
- Per-session player state lives in `systems/state.ts`; scenes must reset their own fields in `create()`.
- Commits: small and descriptive; end with the Co-Authored-By trailer the harness gives you. Don't push, force-push,
  or rewrite history unless asked.

## Skills and agents in this repo

Skills (`.claude/skills/`): `pixel-art-pipeline`, `level-editor-workflow`, `playtest-in-browser`, `setup-art-tools`,
`extend-the-game`. Agents (`.claude/agents/`): `pixel-artist`, `level-designer`, `playtester`. The pixel-plugin
marketplace entry is in `.claude/settings.json`, so Claude Code offers to install it when you open the repo.
