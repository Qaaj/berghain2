---
name: pixel-art-pipeline
description: Draw or change pixel art for Berghain2 (props, tiles, tilesets, train sprites) with the Python toolkit in art/scripts, wired into asset pipeline graphs (content/pipelines) that write the PNGs and the Aseprite copies through pixel-plugin's pixel-mcp, or generate candidates with an image model. Use when asked to add, redraw, recolour or fix any sprite, prop, tile, tileset or shopfront, or to "make more art" for the street, the Späti or the U-Bahn.
---

# Pixel art pipeline

Art in this repo is **code**, and every asset file is produced by a **pipeline graph** in `content/pipelines/`
(`docs/content-graphs.md`, decision 5). A `source.python` node calls a drawing function in `art/scripts/*_art.py`
(which returns a `Sprite` and touches nothing), and an `out.asset` node writes the PNG the game loads (scaled 3x, or
1x for tile kits) plus an editable `.aseprite` in `art/` through pixel-mcp. Each file has exactly one owning
output node, and `npm run build` fails on a file under `public/assets/` or `art/tilesets/` that has none. Never edit
the generated PNG or tileset JSON by hand: change the script or the graph and run `npm run art` (= `npm run graph -- run`).

Not everything is drawn in Python: hand-drawn art stays an editable `.aseprite` read by a `source.aseprite` node
(`art/pickup_bottle.aseprite`, `pickup_cigarettes`, `spati_fridge`: draw there, then `npm run art`; never point an
`out.asset`'s `aseprite` copy at such a file), and the 2015 art ships as it is from `art/source/og/` (`source.file` /
`source.text` → output, pipeline `og`). Kit guides (`op.tile_guide`) and the levels built from each kit
(`source.level`, see the `level-editor-workflow` skill) sit in the kit's pipeline.

## Where things live

| Kind | Script | Output |
|---|---|---|
| Neukölln street tileset (facades, windows, balconies, shopfronts, props, graffiti, skyline, markers) | `art/scripts/street_facades.py`, `street_shops.py`, `street_props.py`, `street_plaza.py`, assembled by `street_art.py` | `art/tilesets/neukoelln_street.png/.json`, `art/neukoelln_street.aseprite` |
| U-Bahn station tileset + train sprites | `art/scripts/ubahn_art.py` | `art/tilesets/ubahn_station.*`, `public/assets/ubahn/train_*.png` |
| Späti interior props and tiles | `art/scripts/spati_art.py` | `art/spati_*.aseprite`, `public/assets/building/spati/*.png` |
| Talking NPCs: the dealer (sprite, talk close-up, drug pickups) and Jule (sprite, close-up) | `art/scripts/npc_art.py` | `art/npc_*.aseprite`, `public/assets/npc/{dealer,jule}.png`, `public/assets/talk/{dealer,jule}.png`, `public/assets/pickups/pickup_*.png` |
| What moves on the streets: passers-by, dog, cyclists, cars, pigeons, rat, cat, window silhouettes, Döner spit | `art/scripts/street_life_art.py` | `art/street_*.aseprite`, `public/assets/street/*.png` (sheets, frames used by `src/systems/street/`) |
| Hand-drawn: bottle and cigarettes pickups, the Späti fridge | `art/pickup_*.aseprite`, `art/spati_fridge.aseprite` (sources) | `public/assets/pickups/pickup_{bottle,cigarettes}.png`, `public/assets/building/inside/spati_fridge.png` |
| From 2015: punk, NPC sheet, fire bin, logo, bitmap font | `art/source/og/` (sources) | `public/assets/{punker,npc,fire_bin,logo}.png`, `public/assets/fonts/carrier_command.*` |

Each script has a pipeline of the same name: `street`, `fhain`, `ubahn`, `spati`, `dj`, `inspect`, `npc`,
`street_life`, plus `og`
(`content/pipelines/<name>.graph.json`). `experiments` holds LLM trials that don't ship.

Toolkit: `pipeline_worker.py` (the Python side of the evaluator: draws, runs the Pillow ops, writes PNGs, talks to
pixel-mcp), `spriteart.py` (`Sprite`: `rect`, `hline`, `vline`, `line`, `ellipse`, `grid`, `text` with a 3x5 font, `erase`,
`blit`; `Studio.make` pushes a sprite to Aseprite and exports it), `sheet.py` (`TileSheet`: packs named blocks onto a
16-column sheet and writes the catalog), `pixelmcp.py` (JSON-RPC client for pixel-mcp), `tile_guide.py` (labelled
picture of a tileset), `aseprite_file.py` (reads `.aseprite` files when the Aseprite CLI isn't set up).

## Recipe: add or change an asset

1. Find the drawing function (or add one) and keep to the **palette** in `spriteart.P` (OG colours first: browns
   `#4f4531 #362f20 #3f3c35 #5b5340`, dim warm lights `#e0a845`, neon pink `#ff71f0`, cyan `#71faff`, green `#12ff00`).
2. **Tile kits**: a block is `sheet.add('name', w_tiles, h_tiles)` returning a `Sprite` of `w*16 x h*16` pixels with
   no outline. Everything is aligned to the 16px grid so the Sprite Fusion editor can slice it. Add a new section
   with `sheet.group('title')`. Names become the catalog keys that the map scripts use (`L.put('props', 'lamp', x, y)`).
   A block that **shines** (a sign, a lit window, a screen) also needs a rule in `art/scripts/glow_art.py`: block name
   pattern, which of its pixels, and a class (`STEADY`, `TV`, `NEON`, `FITTING`, `BEAT`, `SPOT` for bright without
   throwing light, `PAINT`). Without one it's dimmed like the wall around it. The pipeline writes the glow sheet next to
   the kit's; the classes' strengths are in `GLOW` in `src/systems/levelglow.ts`. Draw everything as if fully lit.
3. **Standalone props** (Späti, train, NPCs): a function returning `Sprite(w, h)` (1px outline pad by default).
   Tile kits: a function returning the `TileSheet` (`source.tilesheet` writes the sheet and its catalog).
4. **Wire it into the pipeline** if it's new: in the script's `content/pipelines/<name>.graph.json` add a
   `source.python` node (`module`, `function`, optional `args` as a JSON array) and an `out.asset` node (`path` under
   `public/assets/`, `scale` 3, `aseprite` `art/<name>.aseprite`), connected `image` → `image`, one row lower than the
   last one (`pos` steps of 150). Use the graph tools rather than editing the JSON: the `berghain-graph` MCP server
   (`add_node`, `connect`, `run_pipeline`) or the CLI:
   ```bash
   npm run graph -- node add npc source.python --id kiosk --pos 0,1350 --params '{"module":"npc_art","function":"kiosk"}'
   npm run graph -- node add npc out.asset --id kiosk_png --pos 340,1350 --params '{"path":"public/assets/npc/kiosk.png","scale":3,"aseprite":"art/npc_kiosk.aseprite"}'
   npm run graph -- connect npc kiosk kiosk_png
   npm run graph -- validate && npm run graph -- run npc
   ```
   Only changed nodes re-run; outputs whose pixels didn't change aren't rewritten. `--no-aseprite` skips the Aseprite
   step (with a warning) when pixel-mcp isn't available. The old `python3 art/scripts/<script>.py` entry points still
   work.
5. **Look at it.** `get_node_output` on the MCP server returns a node's thumbnail as an image (CLI:
   `npm run graph -- output npc kiosk` prints the PNG path). The kit guide is `art/tilesets/<kit>_guide.png`;
   `python3 art/scripts/tile_guide.py neukoelln_street 3 14` writes labelled slices to `.graph-cache/tile_guide/`
   for a closer look. Read the PNG, don't assume. Check at 3x, on the game's dark
   background, next to neighbouring tiles.
6. Levels built from a kit re-run with it (`npm run art` covers them; `npm run maps` runs only the level pipelines).
   If you renamed blocks, fix the builders, then play-test (`playtest-in-browser`).
   If a prop is a new standalone texture, add it to the preload list in `src/scenes/BootScene.ts`.

## Style notes

- Night-time Neukölln: dim plaster, a few warm lit windows, neon accents, orange sodium sky. Keep contrast low
  except for the things the player should notice.
- Pixel scale is fixed: 1 native pixel = 3 screen pixels. The player is 32 native pixels tall; windows are 2x3 tiles,
  a storey is 4 tiles, a shopfront is 6x4 tiles with the door on column 4.
- Draw dark-to-light shading with `shade(colour, factor)` and blends with `mix(a, b, t)`; avoid pure black except
  for outlines (`#121114`).
- Text on signs uses the built-in 3x5 font (`Ä Ö Ü` draw their dots above). Add missing glyphs to `FONT`.

## Generated art (image models)

Pipelines can also start from `source.llm_image` / `source.llm_edit` (and write prompts with `llm.text`, rank with
`vision.rank`). Conform the result to the house style with `op.remove_bg` → `op.crop` (trim) → `op.downscale` (native
size) → `op.quantize` (with `palette.spriteart`) → `op.outline`, and compare against the drawn version in a `pick`
node. Model nodes never call a provider while evaluating: `npm run graph -- cost <graph>` shows the price,
`run <graph> --regenerate <node>` calls it (keys in `.env.local`), `variants <graph> <node>` lists the results and
`pin <graph> <node> <i>` commits one to `art/generated/`. On MCP: `estimate_cost`, then `regenerate` with
`confirm_cost_usd` (it refuses without it; ask the user first), `list_variants` (returns the images) and `pin`. An `out.asset` refuses unpinned input. See
`content/pipelines/experiments.graph.json` and `tools/graph/providers/README.md`.

## pixel-mcp quirks

- Use `draw_pixels` for everything. If a `draw_rectangle` creates the cel at an offset, later `draw_pixels` land
  shifted; the worker (and `Studio.make`) avoid it by always starting with the canvas corners as transparent pixels.
- The `.aseprite` copies stay at native size; the shipped PNG is scaled with Pillow (nearest).
- Batches above about 2000 pixels are split.

## When Claude drives the pixel-plugin tools directly

You can also call the plugin's tools (`create_canvas`, `draw_pixels`, `export_sprite`, ...) for one-off sketches,
then port the result into a script and a pipeline node so it is reproducible. Prefer scripts for anything that ships.
