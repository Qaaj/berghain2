---
name: level-editor-workflow
description: Build, change or import levels for Berghain2 with the Sprite Fusion tilemap editor and the repo's tile kits. Use when asked to design the street or the U-Bahn station, add buildings/shops/props to a level, add a marker type, import a Sprite Fusion export (map.zip), regenerate the starter levels, or debug why a map looks wrong in the game.
---

# Level editor workflow

The street (`Street` scene) and the U-Bahn (`Ubahn` scene) are **tile levels**. People build them in the Sprite
Fusion desktop editor from the repo's tilesets; the game loads the result. The full user guide is
[art/EDITOR.md](../../../art/EDITOR.md): read it first and point people to it.

## The contract

- Tilesets (import them as-is, **tile size 16**): `art/tilesets/neukoelln_street.png`, `friedrichshain_street.png`,
  `ubahn_station.png`, `ubahn_fhain.png`. Labelled guides (`*_guide.png`) next to them show every block.
- Every level is a **pipeline output** (`docs/content-graphs.md`), in the same graph as the kit it's built from, so
  changing tiles re-runs the map: kit (`source.tilesheet`) → `source.level` (a `build_*_map.py` builder) → `pick` →
  `out.data public/assets/tilemaps/<level>.json`; the kit also feeds `<level>_sheet.png` (3x) and the level node
  `<level>_catalog.json`. Sprite Fusion imports are `source.sprite_fusion` nodes in the same pick, so the built layout
  and an import stay A/B-able and the map has one owner. Rooms (`building`, `dj`) are `source.level` nodes fed by the
  room tileset (`kit`) and every prop (`sprites`, known by node id), with no pick.
- Levels are **15 tiles tall** (one screen at 48px per tile). Ground: row 13 is walked on, row 14 is fill.
- Layer names drive behaviour (`src/systems/tilelevel.ts`):
  `far*` half-speed parallax · `markers` never drawn, spawns entities · `front*` over the player · any layer with
  `collider: true` is solid (`ground`) · everything else is drawn behind the player in file order.
- **Marker tiles** (letters on coloured squares in the tileset's `markers` section) place things; an entity stands on
  the **bottom** of its tile and adjacent same-kind markers merge. Street: P start, D door (→ Späti), U ubahn,
  S/W/C NPCs, X dealer, J Jule, F fire bin, K cat. U-Bahn: P start, E stairs, T train stop, V ticket, S/W passengers.
  The names come from the catalog (`marker_door` → `door`); `StreetScene`/`UbahnScene` decide what each does.

## Import an export

```bash
npm run import-map -- street ~/Downloads/map.zip      # or: fhain, ubahn, ubahn_fhain   (MCP: import_map)
```

It copies the zip to `art/maps/<level>.zip`, adds a `source.sprite_fusion` node (`<level>_import`) to the level's
pick, picks it and runs the pipeline. The node (`art/scripts/import_map.py`) reads the Phaser/Tiled JSON export or
Sprite Fusion's own JSON and matches tiles to the kit **by pixels** (so export ids may differ; tiles with identical
pixels collapse to the first id, blank tiles to empty), keeping layer names and collider flags. If it reports tiles
that aren't in the kit, the editor project used an edited copy of the tileset; re-import the original. Back to the
built level: `npm run graph -- set street street_layout picked 0`, then `npm run maps`. Commit the zip.

## Regenerate / edit the starter levels

`art/scripts/build_street_map.py`, `build_fhain_map.py` and `build_ubahn_map.py` build the starter levels with
`Level.put(layer, block_name, x, y)` and return the `Level` (no file writing: the pipeline does that with the kit
wired into it). Edit them for a scripted change, then `npm run maps` (the pipelines with levels;
`npm run graph -- output street street_map` shows the rendered level). Prefer the editor for hand-designed levels;
prefer the scripts for bulk or repeatable changes. Don't hand-edit `public/assets/tilemaps/*`.

## Adding to the kit

1. New block or marker: add the drawing in `street_*.py` / `ubahn_art.py` (see the `pixel-art-pipeline` skill),
   then `npm run art`: the kit, its guide and every level built from it re-run.
2. New marker behaviour: add the marker in `street_props.MARKERS` (or `ubahn_art.MARKERS`), rerun, then handle the
   name in the scene: `level.markersNamed('thing')` returns `{x, y, w}` boxes (y is the bottom).
3. New level: create `build_<name>_map.py` with a `build()` returning `Level('<kit>', w, h)`; in the kit's pipeline add
   `source.level` (module, `build`, name `<name>`; kit image and catalog wired in) → `pick` → `out.data
   public/assets/tilemaps/<name>.json`, plus `<name>_catalog.json` from the level's catalog and `<name>_sheet.png`
   (`out.asset`, scale 3) from the kit (copy the `street_*` nodes in `street.graph.json`). Then preload with
   `TileLevel.preload(this, '<name>')` in `BootScene` and make a scene like `StreetScene`. `npm run build` fails on
   any file under `public/assets/` no pipeline owns.

## Checks before handing a level back

`npm run build`, then play it: spawn point correct, ground continuous (on the street a gap is a pit: falling below the screen resets health to zero), doors and
markers react, nothing floating, `far` layer wide enough for the camera (about half the level width plus one screen).
