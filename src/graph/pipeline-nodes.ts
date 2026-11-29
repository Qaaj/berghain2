import { registerNodeTypes, type NodeTypeDef, type ParamDef, type SocketDef } from './nodes';

// Asset pipeline node types (docs/content-graphs.md, decisions 5, 7 and 8). Pipelines are dataflow graphs evaluated
// at design time by tools/graph/pipeline/. Importing this module registers the types, so the editor and the
// validator can render and check them; their behaviour lives in the evaluator.
//
// Every image value is a list of *variants* (usually one). Ops run on each variant, `pick` chooses one, and
// `out.asset` only accepts exactly one. Provider-backed nodes (see PROVIDER_NODES) never call a model while
// evaluating: they read their pinned result from art/generated/, and only an explicit regenerate calls the provider.

const C = {
  source: '#e08a3c',
  ai: '#d26ba0',
  text: '#9fd36b',
  op: '#8fb4e8',
  palette: '#e86a8f',
  pick: '#e8c35a',
  out: '#c9b8f0',
};

const img = (name: string, extra: Partial<SocketDef> = {}): SocketDef => ({ name, type: 'image', ...extra });
const text = (name: string, extra: Partial<SocketDef> = {}): SocketDef => ({ name, type: 'text', ...extra });

const providerParams = (capability: string): ParamDef[] => [
  { name: 'provider', type: 'provider', capability, default: '', doc: `Empty picks the first provider with a key for ${capability}.` },
  { name: 'model', type: 'string', default: '', doc: "Empty uses the provider's default model." },
];

const imageRequestParams: ParamDef[] = [
  { name: 'prompt', type: 'text', default: '', doc: 'Used when the prompt input is not connected; otherwise appended to it.' },
  { name: 'negative', type: 'text', default: '', doc: 'What to avoid. Folded into the prompt for providers without a negative prompt.' },
  { name: 'width', type: 'number', default: 1024 },
  { name: 'height', type: 'number', default: 1024 },
  { name: 'count', type: 'number', default: 4, doc: 'Variants per Generate. Not part of the pin hash.' },
  { name: 'seed', type: 'number', default: 0, doc: '0 = random. Honoured where the provider supports seeds.' },
  { name: 'transparent', type: 'boolean', default: true, doc: 'Ask for a transparent background where supported.' },
];

export const PIPELINE_NODE_TYPES: NodeTypeDef[] = [
  // ---------------------------------------------------------------------------------------------------- sources
  {
    type: 'source.python',
    kinds: ['pipeline'],
    title: 'Python drawing',
    category: 'source',
    color: C.source,
    doc: 'Calls a drawing function in art/scripts/<module>.py and returns its sprite at native resolution (with the sprite\'s own 1px outline if it has one). The function must return a spriteart.Sprite and have no side effects.',
    inputs: [],
    outputs: [img('image')],
    params: [
      { name: 'module', type: 'string', default: 'npc_art', doc: 'File in art/scripts without .py, e.g. npc_art.' },
      { name: 'function', type: 'string', default: 'weed', doc: 'Top-level function in that module.' },
      { name: 'args', type: 'string', default: '', doc: 'Optional JSON array of positional arguments, e.g. [true, false, "U7"].' },
    ],
  },
  {
    type: 'source.tilesheet',
    kinds: ['pipeline'],
    title: 'Python tile kit',
    category: 'source',
    color: C.source,
    doc: 'Calls a function in art/scripts/<module>.py that returns a sheet.TileSheet: outputs the packed 16px tileset and its block catalog (JSON) for the level tools.',
    inputs: [],
    outputs: [img('image'), text('catalog')],
    params: [
      { name: 'module', type: 'string', default: 'street_art' },
      { name: 'function', type: 'string', default: 'build' },
      { name: 'args', type: 'string', default: '', doc: 'Optional JSON array, e.g. ["fhain"].' },
    ],
  },
  {
    type: 'source.file',
    kinds: ['pipeline'],
    title: 'Image file',
    category: 'source',
    color: C.source,
    doc: 'An existing PNG in the repo: a reference picture, or art kept as a PNG (the 2015 originals live in art/source/og/). An Asset file at scale 1 ships it byte for byte. Never point it at a file a pipeline writes.',
    inputs: [],
    outputs: [img('image')],
    params: [{ name: 'path', type: 'path', default: 'art/source/', doc: 'Repo-relative path to a PNG.' }],
  },
  {
    type: 'source.aseprite',
    kinds: ['pipeline'],
    title: 'Aseprite file',
    category: 'source',
    color: C.source,
    doc: 'Hand-drawn art kept as an editable .aseprite: one frame, flattened (visible layers) at native size. Read only, so you keep drawing in Aseprite and the pipeline owns the PNG. Exported with the Aseprite CLI when it is set up, else read directly (normal blending only).',
    inputs: [],
    outputs: [img('image')],
    params: [
      { name: 'path', type: 'path', default: 'art/', doc: "Repo-relative .aseprite, e.g. art/pickup_bottle.aseprite. Must not be any Asset file's aseprite copy." },
      { name: 'frame', type: 'number', default: 0, doc: 'Frame index, from 0.' },
      { name: 'layer', type: 'string', default: '', doc: 'Only this layer. Empty = every visible layer.' },
    ],
  },
  {
    type: 'source.text',
    kinds: ['pipeline'],
    title: 'Text file',
    category: 'source',
    color: C.source,
    doc: "An existing text file in the repo (UTF-8), e.g. a bitmap font's .xml. Wire it into a Data file to ship it unchanged.",
    inputs: [],
    outputs: [text('text')],
    params: [{ name: 'path', type: 'path', default: 'art/source/', doc: 'Repo-relative path.' }],
  },
  {
    type: 'source.llm_image',
    kinds: ['pipeline'],
    title: 'Generate image',
    category: 'ai',
    color: C.ai,
    doc: 'Generates images with a model (capability image.generate). Outputs every variant of the last Generate until one is pinned; after that, the pinned image from art/generated/. Evaluating never calls the provider: use Generate (regenerate) for that.',
    inputs: [text('prompt', { optional: true }), img('references', { optional: true, multi: true, label: 'reference images' })],
    outputs: [img('image', { label: 'variants' })],
    params: [...providerParams('image.generate'), ...imageRequestParams],
  },
  {
    type: 'source.llm_edit',
    kinds: ['pipeline'],
    title: 'Edit image',
    category: 'ai',
    color: C.ai,
    doc: 'Repaints an input image from a prompt (capability image.edit), optionally only where the mask is white. Pinned like Generate image.',
    inputs: [img('image'), img('mask', { optional: true }), text('prompt', { optional: true })],
    outputs: [img('image', { label: 'variants' })],
    params: [...providerParams('image.edit'), ...imageRequestParams],
  },

  // ---------------------------------------------------------------------------------------------------- text
  {
    type: 'text.prompt',
    kinds: ['pipeline'],
    title: 'Prompt template',
    category: 'text',
    color: C.text,
    doc: 'Fills {a}, {b}, {c} and {d} in the template with the connected inputs. Numbers and colours are written as text.',
    inputs: ['a', 'b', 'c', 'd'].map((n) => ({ name: n, type: 'any' as const, optional: true })),
    outputs: [text('text')],
    params: [{ name: 'template', type: 'text', default: 'pixel art of {a}, {b}' }],
  },
  {
    type: 'llm.text',
    kinds: ['pipeline'],
    title: 'Write text',
    category: 'ai',
    color: C.ai,
    doc: 'Asks a language model (capability text), e.g. to turn a mission description into an image prompt. Pinned like the image nodes, as art/generated/<graph>/<node>/<hash>.txt.',
    inputs: [text('prompt', { optional: true })],
    outputs: [text('text')],
    params: [
      ...providerParams('text'),
      { name: 'system', type: 'text', default: '' },
      { name: 'prompt', type: 'text', default: '', doc: 'Used when the prompt input is not connected; otherwise appended to it.' },
      { name: 'maxTokens', type: 'number', default: 600 },
      { name: 'temperature', type: 'number', default: 0.7 },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- palettes
  {
    type: 'palette.spriteart',
    kinds: ['pipeline'],
    title: 'Shared palette',
    category: 'palette',
    color: C.palette,
    doc: 'spriteart.P, the repo\'s shared palette (OG colours first). Optionally only some of its keys.',
    inputs: [],
    outputs: [{ name: 'palette', type: 'palette' }],
    params: [{ name: 'only', type: 'string', default: '', doc: 'Comma-separated keys or prefixes, e.g. "K,W,G1,G2". Empty = all.' }],
  },
  {
    type: 'palette.custom',
    kinds: ['pipeline'],
    title: 'Custom palette',
    category: 'palette',
    color: C.palette,
    doc: 'A palette typed in by hand: hex colours separated by spaces, commas or new lines.',
    inputs: [],
    outputs: [{ name: 'palette', type: 'palette' }],
    params: [{ name: 'colors', type: 'text', default: '#121114 #262525 #f0ece0' }],
  },

  // ---------------------------------------------------------------------------------------------------- ops
  {
    type: 'op.downscale',
    kinds: ['pipeline'],
    title: 'Downscale',
    category: 'op',
    color: C.op,
    doc: 'Shrinks to native pixel size (the 16px grid, before the 3x). Set width or height to 0 to keep the aspect ratio. Area averages, nearest keeps hard pixels.',
    inputs: [img('image')],
    outputs: [img('image')],
    params: [
      { name: 'width', type: 'number', default: 16 },
      { name: 'height', type: 'number', default: 0 },
      { name: 'method', type: 'enum', options: ['area', 'nearest', 'bilinear'], default: 'area' },
    ],
  },
  {
    type: 'op.quantize',
    kinds: ['pipeline'],
    title: 'Quantise',
    category: 'op',
    color: C.op,
    doc: 'Snaps every pixel to the nearest palette colour; pixels under the alpha threshold become transparent, the rest opaque.',
    inputs: [img('image'), { name: 'palette', type: 'palette' }],
    outputs: [img('image')],
    params: [
      { name: 'alpha_threshold', type: 'number', default: 128 },
      { name: 'max_colors', type: 'number', default: 0, doc: 'Keep only the N palette colours used most. 0 = no limit.' },
      { name: 'dither', type: 'enum', options: ['none', 'ordered'], default: 'none' },
    ],
  },
  {
    type: 'op.outline',
    kinds: ['pipeline'],
    title: 'Outline',
    category: 'op',
    color: C.op,
    doc: 'Rings the opaque pixels with a 1px line, like spriteart.Sprite(outline=True) (K0, 4-neighbour). The HUD pickups use #262525.',
    inputs: [img('image')],
    outputs: [img('image')],
    params: [
      { name: 'color', type: 'color', default: '#121114' },
      { name: 'pad', type: 'boolean', default: true, doc: 'Grow the canvas by 1px on each side so the line fits.' },
      { name: 'diagonal', type: 'boolean', default: false, doc: '8-neighbour: square corners instead of round ones.' },
    ],
  },
  {
    type: 'op.remove_bg',
    kinds: ['pipeline'],
    title: 'Remove background',
    category: 'op',
    color: C.op,
    doc: 'Makes the backdrop transparent: flood-fills from the corners (keeps enclosed areas), or removes one colour everywhere.',
    inputs: [img('image')],
    outputs: [img('image')],
    params: [
      { name: 'mode', type: 'enum', options: ['corners', 'color'], default: 'corners' },
      { name: 'color', type: 'color', default: '#ffffff', doc: 'mode = color only.' },
      { name: 'tolerance', type: 'number', default: 24, doc: 'Max difference per channel, 0-255.' },
    ],
  },
  {
    type: 'op.crop',
    kinds: ['pipeline'],
    title: 'Crop',
    category: 'op',
    color: C.op,
    doc: 'Trims to the opaque pixels, or cuts out a rectangle; then pads with transparency.',
    inputs: [img('image')],
    outputs: [img('image')],
    params: [
      { name: 'mode', type: 'enum', options: ['trim', 'rect'], default: 'trim' },
      { name: 'x', type: 'number', default: 0 },
      { name: 'y', type: 'number', default: 0 },
      { name: 'width', type: 'number', default: 0 },
      { name: 'height', type: 'number', default: 0 },
      { name: 'padding', type: 'number', default: 0 },
    ],
  },
  {
    type: 'op.scale',
    kinds: ['pipeline'],
    title: 'Scale',
    category: 'op',
    color: C.op,
    doc: 'Whole-number nearest-neighbour upscale. out.asset already scales; use this for previews or sheets of scaled frames.',
    inputs: [img('image')],
    outputs: [img('image')],
    params: [{ name: 'factor', type: 'number', default: 3 }],
  },
  {
    type: 'op.sheet',
    kinds: ['pipeline'],
    title: 'Sprite sheet',
    category: 'op',
    color: C.op,
    doc: 'Lays frames out left to right (edge order, every variant of every edge), wrapping after `cols`. Cells default to the largest frame.',
    inputs: [img('frames', { multi: true })],
    outputs: [img('image')],
    params: [
      { name: 'cols', type: 'number', default: 0, doc: '0 = one row.' },
      { name: 'cell_width', type: 'number', default: 0 },
      { name: 'cell_height', type: 'number', default: 0 },
      { name: 'gap', type: 'number', default: 0 },
    ],
  },
  {
    type: 'op.compose',
    kinds: ['pipeline'],
    title: 'Compose',
    category: 'op',
    color: C.op,
    doc: 'Draws the overlay on top of the base at (x, y), keeping the base size.',
    inputs: [img('base'), img('overlay')],
    outputs: [img('image')],
    params: [
      { name: 'x', type: 'number', default: 0 },
      { name: 'y', type: 'number', default: 0 },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- levels
  {
    type: 'source.level',
    kinds: ['pipeline'],
    title: 'Python level',
    category: 'source',
    color: C.source,
    doc: "Calls a level builder in art/scripts/<module>.py (build_*_map.py) with what is wired in, so a level re-runs when its tiles or props change. A tile level (tilemaplib.Level): connect the tile kit's image and catalog; outputs the Tiled JSON, the game's block catalog and a picture. A room (interiorlib.room): connect the room tileset to kit and every prop to sprites; a sprite is known by the id of the node that draws it.",
    inputs: [
      img('kit', { optional: true, label: 'kit / room tileset' }),
      text('catalog', { optional: true, label: 'kit catalog' }),
      img('sprites', { optional: true, multi: true, label: 'props (rooms)' }),
    ],
    outputs: [text('map', { label: 'map (Tiled JSON)' }), text('catalog', { label: 'game catalog' }), img('preview')],
    params: [
      { name: 'module', type: 'string', default: 'build_street_map', doc: 'File in art/scripts without .py.' },
      { name: 'function', type: 'string', default: 'build', doc: 'Returns a tilemaplib.Level or an interiorlib.room() dict, without side effects.' },
      { name: 'args', type: 'string', default: '', doc: 'Optional JSON array of positional arguments.' },
      { name: 'name', type: 'string', default: '', doc: 'Tile levels: the file stem the game loads (street: tilemaps/street.json, street_sheet.png).' },
    ],
  },
  {
    type: 'source.sprite_fusion',
    kinds: ['pipeline'],
    title: 'Sprite Fusion map',
    category: 'source',
    color: C.source,
    doc: 'A map exported from the Sprite Fusion tilemap editor (the map.zip, committed under art/maps/), matched tile by tile against the wired-in kit. Same outputs as Python level; put both into a Pick to A/B the import against the built layout. npm run import-map -- <level> <zip> adds one.',
    inputs: [img('kit'), text('catalog', { label: 'kit catalog' })],
    outputs: [text('map', { label: 'map (Tiled JSON)' }), text('catalog', { label: 'game catalog' }), img('preview')],
    params: [
      { name: 'path', type: 'path', default: 'art/maps/', doc: 'Repo-relative export, e.g. art/maps/street.zip.' },
      { name: 'name', type: 'string', default: '', doc: 'The file stem the game loads, e.g. street.' },
    ],
  },
  {
    type: 'op.tile_guide',
    kinds: ['pipeline'],
    title: 'Tile guide',
    category: 'op',
    color: C.op,
    doc: 'A labelled picture of a tile kit: every catalog block outlined and named on a dark backdrop. For people placing tiles in Sprite Fusion (art/tilesets/<kit>_guide.png).',
    inputs: [img('image', { label: 'kit' }), text('catalog')],
    outputs: [img('image')],
    params: [{ name: 'scale', type: 'number', default: 3 }],
  },

  // ---------------------------------------------------------------------------------------------------- choosing
  {
    type: 'vision.rank',
    kinds: ['pipeline'],
    title: 'Rank variants',
    category: 'ai',
    color: C.ai,
    doc: 'Shows every variant to a vision model with the criteria and gets back the best index and why. Wire `best` into a pick node. Scale native sprites up first (op.scale) so the model can see them. Pinned like the other model nodes.',
    inputs: [img('variants', { multi: true }), text('criteria', { optional: true })],
    outputs: [{ name: 'best', type: 'number' }, text('reasoning')],
    params: [
      ...providerParams('vision'),
      { name: 'criteria', type: 'text', default: 'Reads clearly at 3x as a 16px-grid pixel-art game sprite; clean silhouette; fits a gritty Berlin street.' },
    ],
  },
  {
    type: 'pick',
    kinds: ['pipeline'],
    title: 'Pick',
    category: 'pick',
    color: C.pick,
    doc: 'The A/B node: every variant of every connected edge (in edge order) is a candidate; `picked` chooses one. A connected index (e.g. from Rank variants) wins over the param. Takes images, or texts such as maps (one candidate per edge), not both.',
    inputs: [{ name: 'variants', type: 'any', multi: true, label: 'candidates' }, { name: 'index', type: 'number', optional: true }],
    outputs: [{ name: 'image', type: 'any', label: 'picked' }],
    params: [{ name: 'picked', type: 'number', default: 0 }],
  },

  // ---------------------------------------------------------------------------------------------------- outputs
  {
    type: 'out.asset',
    kinds: ['pipeline'],
    title: 'Asset file',
    category: 'output',
    color: C.out,
    doc: 'Writes the image (exactly one variant) as a PNG the game ships, scaled by `scale`. Each file has exactly one owning output node across all pipelines. With an aseprite path, the native-size picture is also saved as an editable .aseprite through pixel-mcp.',
    inputs: [img('image')],
    outputs: [],
    params: [
      { name: 'path', type: 'path', default: 'public/assets/', doc: 'Repo-relative, under public/assets/ (or art/tilesets/ for tile kits).' },
      { name: 'scale', type: 'number', default: 3 },
      { name: 'aseprite', type: 'path', default: '', doc: 'Optional art/<name>.aseprite editable copy.' },
    ],
  },
  {
    type: 'out.data',
    kinds: ['pipeline'],
    title: 'Data file',
    category: 'output',
    color: C.out,
    doc: 'Writes text (a tile kit catalog, a level map, a font file) to a file, byte for byte. Same ownership rule as Asset file.',
    inputs: [text('text')],
    outputs: [],
    params: [{ name: 'path', type: 'path', default: 'art/tilesets/', doc: 'Repo-relative, under public/assets/ or art/tilesets/.' }],
  },
];

// Types whose result comes from a model: pinned in art/generated/, produced only on an explicit regenerate
export const PROVIDER_NODES: Record<string, { capability: 'text' | 'image.generate' | 'image.edit' | 'vision'; result: 'image' | 'text' | 'rank' }> = {
  'source.llm_image': { capability: 'image.generate', result: 'image' },
  'source.llm_edit': { capability: 'image.edit', result: 'image' },
  'llm.text': { capability: 'text', result: 'text' },
  'vision.rank': { capability: 'vision', result: 'rank' },
};

export const OUTPUT_NODES = ['out.asset', 'out.data'];

// Where pipelines may write. Tile kits live in art/tilesets/ because the level tools and Sprite Fusion read them there.
export const OUTPUT_ROOTS = ['public/assets/', 'art/tilesets/'];

registerNodeTypes(PIPELINE_NODE_TYPES);
