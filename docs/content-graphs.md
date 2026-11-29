# Content graphs

Story, missions, dialogue and asset generation are node graphs: JSON files under `content/`, edited in a node editor
(`npm run dev`, then `/editor`), by agents through a CLI and an MCP server, or by hand. The game interprets the flow
graphs at runtime; the asset pipelines run at design time and write the files the game loads.

## Decisions

1. **Graph JSON in the repo is the source of truth.** The game interprets it; nothing generates TypeScript. Git is the
   history, diff and branching tool, and there is no backend or database.
2. **There are two graph families in one editor, linked only by IDs.**
   - *Flow* graphs (story, missions, dialogue) are interpreted by the game: a node waits for a trigger, follows an
     edge and applies effects.
   - *Pipeline* graphs (assets) are dataflow, evaluated at design time with a per-node cache, and write files under
     `public/assets/`.
   - A flow graph refers to an asset by item or NPC ID and never holds an image node.
3. **Story → missions → dialogue.**
   - The story graph sequences chapters and starts missions.
   - A mission graph tracks steps.
   - A dialogue graph does the transactions (take, give, pay) and *emits events*.
   - Graphs never link across files with edges. They talk through events and shared state (`flag()`, `at(mission,
     step)`, `done(mission)`).
   - Rule: dialogue does things, missions track things, the story sequences missions.
4. **LLMs run at design time only.** Drafted text goes into `public/assets/localisation/data.json` and generated
   images into pinned files, both reviewed in git. The game never calls a model. A runtime LLM conversation may come
   later as one fenced node type that resolves to named outcomes.
5. **Pipelines own every asset file.** Each output file has exactly one owner, a pipeline output node. The existing
   Python drawings (`art/scripts/*_art.py`) are a *source node* type, and so is LLM image generation. Both feed a
   pixel-art conform chain (downscale to the 16px grid, quantise to `spriteart.P`, outline, 3x, Aseprite).
   Hand-drawn `.aseprite` files, art kept as it is (`art/source/`), level builders and Sprite Fusion exports are
   source nodes too, so the pipelines are the complete picture of the shipped files. `npm run art` evaluates the
   pipelines, and `validate` errors on any file under `public/assets/` (except localisation) or `art/tilesets/`
   without an owner.
6. **One engine with three faces.** The engine is shared TypeScript under `src/graph/` (browser-safe) and
   `tools/graph/` (Node). The faces:
   - the editor UI
   - the CLI (`npm run graph -- …`)
   - an MCP server, so Claude Code and the repo agents can do everything the editor can

   The editor watches the files: an agent's edit shows up live, and it merges with unsaved local changes or warns
   about them.
7. **Providers are adapters, chosen by capability.** The capabilities are `text`, `image.generate`, `image.edit` and
   `vision`. Each adapter is one file in `tools/graph/providers/` registered in `index.ts`. They read API keys from
   `.env.local` (git-ignored), and keys never reach the browser. Anthropic covers `text` and `vision` (ranking variants,
   writing prompts); OpenAI and Gemini cover image generation and editing.
8. **Generated outputs are pinned and committed.**
   - Every node output is cached under a hash of its inputs and params.
   - A provider is called only on an explicit request: the editor's Generate button, or `--regenerate`.
   - Picked results go to `art/generated/<graph>/<node>/<hash>.png`, with a sidecar `.json` holding the prompt, model
     and seed.
   - Unpicked variants stay in the git-ignored `.graph-cache/`.
   - A fresh clone with no keys still builds every asset.
9. **Conditions and effects are inline typed expressions**, checked against a content registry
   (`content/registry.json`: items with prices and icons, NPCs, game events, constants, message sizes). The editor
   autocompletes them, and `npm run build` fails on unknown IDs. There is no escape hatch to raw TypeScript: a missing
   capability is a new function in `src/graph/expr.ts`.

## Files

```
content/
  registry.json               items, npcs, events the game emits, constants
  story/story.graph.json      kind "story": chapters
  missions/<id>.graph.json    kind "mission"
  dialogue/<npc>.graph.json   kind "dialogue"
  pipelines/<name>.graph.json kind "pipeline"
  tests/<name>.scenario.json  flow regression scenarios (npm run graph -- test, part of npm run build)
src/graph/                    browser-safe engine: types, expr, nodes, runtime, validate, edit, simulate
tools/graph/                  Node: io, ops, pipeline evaluator, cache, providers, cli, mcp, vite plugin
art/generated/                pinned generated outputs (committed)
art/source/, art/maps/        files kept as they are (the 2015 art) and Sprite Fusion exports, read by source nodes
.graph-cache/                 everything else (ignored)
```

## Graph file

```json
{
  "version": 1,
  "id": "jule",
  "kind": "dialogue",
  "title": "Jule",
  "notes": "Tone notes for writers and LLM drafting.",
  "meta": { "broke": "bye" },
  "nodes": [{ "id": "hello", "type": "dialogue.line", "pos": [0, 0], "params": { "choices": [] } }],
  "edges": [{ "from": ["hello", "choice:sure"], "to": ["ask", "in"] }]
}
```

Node IDs are stable and readable, because localisation keys and mission state use them. Sockets that come from a
list param are named `<prefix>:<id>`: `choice:<id>`, `branch:<id>` and `exit:<id>`.

## Flow node types

| Type | Kinds | Params | Sockets |
|---|---|---|---|
| `dialogue.start` | dialogue | `branches: [{id, when}]` | out `branch:<id>`…, `else` |
| `dialogue.line` | dialogue | `choices: [{id, when?, price?, do?}]` | in `in`; out `choice:<id>`… |
| `machine.start` | story, mission | | out `next` |
| `machine.step` | story, mission | `enter?` (effects), `exits: [{id, on?, when?, do?}]` | in `in`; out `exit:<id>`… |
| `machine.end` | story, mission | `enter?`, `outcome: done\|failed` | in `in` |

Text lives in localisation under fixed keys:

- dialogue: `talk.<npc>.<node>.line` and `talk.<npc>.<node>.<choice>`
- missions: `missions.<mission>.title` and `missions.<mission>.<step>`

How a choice behaves:

- A choice with no outgoing edge ends the conversation.
- A choice with a `price` you can't afford goes to `meta.broke`.

How an exit fires:

- An exit fires when its `on` event arrives (if it has one) **and** its `when` holds (if it has one).
- An exit with neither fires as soon as the step is entered.

## Expressions

- **Conditions:** `!has(weed) && money < price(weed)`
- **Effects:** `take(weed); pay(const(jule_tip)); set(jule.done); emit(jule.delivered)`

| Function | Meaning |
|---|---|
| `has(item)`, `count(item)` | inventory |
| `flag(name)` | a remembered fact |
| `money`, `chapter` | numbers (money in cents) |
| `price(item)`, `const(name)` | numbers from the registry |
| `started(m)`, `active(m)`, `done(m)`, `failed(m)`, `at(m, step)` | mission state |
| `give(item)`, `take(item)` | effect: inventory |
| `pay(n)` / `charge(n)` | effect: the player receives / pays cents |
| `set(flag)`, `unset(flag)` | effect: flags |
| `emit(event)` | effect: an event that missions and the story can wait on |
| `start(mission)` | effect: start a mission |
| `chapter(n)` | effect: set the chapter (story only, by convention) |
| `message(key, size?)` | effect: show a localised message (`small`, `medium`, `large`) |

## Pipeline node types

Registered in `src/graph/pipeline-nodes.ts`, evaluated by `tools/graph/pipeline/` (`npm run graph -- run`). Every
image value is a list of variants; ops map over them, `pick` chooses one, and `out.asset` takes exactly one.

| Type | What it does |
|---|---|
| `source.python`, `source.tilesheet` | call a drawing function in `art/scripts/<module>.py` (a `Sprite`, or a `TileSheet` plus its catalog) |
| `source.file`, `source.text` | an existing PNG or text file; an Asset file at scale 1 and a Data file ship them byte for byte |
| `source.aseprite` | one frame of a hand-drawn `.aseprite`, flattened, read only (Aseprite CLI, or a built-in reader) |
| `source.level` | a level builder (`build_*_map.py`) run with the wired-in kit (image + catalog) or room tileset and props (`sprites`, by node id): outputs the map (Tiled JSON), the game catalog and a picture |
| `source.sprite_fusion` | a committed Sprite Fusion export (`art/maps/<level>.zip`) matched against the wired-in kit; same outputs |
| `source.llm_image`, `source.llm_edit`, `llm.text`, `vision.rank` | model nodes: pinned results from `art/generated/`, the provider only on regenerate |
| `text.prompt` | template with `{a}`…`{d}` |
| `palette.spriteart`, `palette.custom` | palettes for `op.quantize` |
| `op.downscale`, `op.quantize`, `op.outline`, `op.remove_bg`, `op.crop`, `op.scale`, `op.sheet`, `op.compose` | Pillow ops in the Python worker |
| `op.tile_guide` | the labelled guide of a tile kit (image + catalog) |
| `pick` | the A/B node: candidates in edge order, `picked` index (or a connected `index`); images, or texts such as maps (one per edge) |
| `out.asset`, `out.data` | write a file under `public/assets/` (or `art/tilesets/` for tile kits); one owner per file; optional `.aseprite` copy |

A tile level lives in its kit's pipeline: kit → `source.level` → `pick` → `out.data tilemaps/<level>.json`, with
`<level>_catalog.json` from the level node and `<level>_sheet.png` from the kit. `npm run import-map -- <level> <zip>`
adds a `source.sprite_fusion` node to that pick and picks it; picking 0 goes back to the built layout. Maps travel as
text with a preview and a summary, so the editor shows and picks them by their picture.

Node statuses: `cached`, `ran`, `pinned`, `unpinned` (variants of the last regenerate, not shippable), `missing`
(never generated for these inputs), `error`, `skipped` (an input failed). The pin hash covers the node's type, params
(except `count`) and input contents, so changing a prompt upstream asks for a new generation.

## CLI and MCP

Both faces are thin layers over `tools/graph/ops.ts` (file IO through `io.ts`, pure edits in `src/graph/edit.ts`) and
the pipeline evaluator, so they can't drift apart. `npm run graph` with no arguments prints every command.

| Operation | CLI (`npm run graph -- …`) | MCP tool |
|---|---|---|
| list, read | `list [kind]`, `show <graph> [--json]` | `list_graphs`, `get_graph` |
| graphs | `create <kind> <id>`, `delete`, `rename`, `set-graph <graph> title\|notes\|meta.x <v>` | `create_graph`, `delete_graph`, `rename_graph`, `set_graph_field` |
| nodes | `node add\|update\|remove` | `add_node`, `update_node`, `remove_node` |
| edges | `connect <graph> hello.choice:sure ask`, `disconnect` | `connect`, `disconnect` |
| params | `set <graph> <node> choices[sure].when '<expr>'`, `get` | `set_param` |
| text | `text get\|set\|keys`, `draft <graph> <node> [--accept]` | `get_text`, `set_text`, `draft_text` |
| registry | `registry [path]`, `registry set <path> <v>` | `get_registry`, `update_registry` |
| vocabulary | `node-types [kind]`, `functions` | `node_types` (both) |
| checks | `validate`, `simulate`, `test` | `validate`, `simulate`, `run_tests` |
| pipelines | `run [--levels]`, `output`, `cost`, `variants`, `pin`, `unpin`, `import-map` | `run_pipeline`, `get_node_output`, `estimate_cost`, `regenerate`, `list_variants`, `pin`, `unpin`, `import_map` |

- `<graph>` is `kind:id`, or a bare id when only one graph has it.
- Param paths reach list rows by index or by id: `choices[2].when`, `exits[pfand].on`. A missing `[id]` row is
  appended, and `null` removes.
- Edges follow the editor's rules: a flow output leads to one place, a single pipeline input takes one edge, socket
  types must match.
- `simulate` runs the game's `FlowRuntime` over a starting state and a script of steps: `boot`, `talk <npc>: a, b`,
  `emit <event>`, `give|take <item>`, `pay|charge|money <cents>`, `set|unset <flag>`, `expect <condition>`. It prints
  the effect log, the final state and the mission states. A scenario file adds `expect`, the final state to check:
  money and chapter exactly, inventory and flags as sets, missions per key.
- `get_node_output`, `list_variants` and `regenerate` return thumbnails as MCP image content, so an agent can see
  them.
- `regenerate` returns the cost estimate and does nothing until it's called again with `confirm_cost_usd` at or above
  the estimate.
- The MCP server speaks stdio. Only protocol goes to stdout, and the Python worker stops after 30 s idle and on
  exit. `npm run graph-mcp-check` drives it end to end with the SDK client.
