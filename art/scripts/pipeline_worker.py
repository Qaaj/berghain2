"""Long-lived worker for the asset pipeline evaluator (tools/graph/pipeline/).

TypeScript orchestrates; this process does the pixel work: it calls the drawing functions in art/scripts/*_art.py
and the level builders in build_*_map.py, reads hand-drawn .aseprite files and Sprite Fusion exports, runs the image
ops with Pillow, writes the shipped files and pushes editable copies into Aseprite through pixel-mcp.

Protocol: one JSON object per line on stdin, {"id", "op", ...args}; one reply per line on stdout,
{"id", "ok": true, "result"} or {"id", "ok": false, "error"}. Anything the drawing code prints goes to stderr.
"""
import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import traceback

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PROTO = sys.stdout
sys.stdout = sys.stderr  # stray prints from drawing code must not corrupt the protocol


def hex_rgba(col):
    h = col.lstrip('#')
    if len(h) == 3:
        h = ''.join(ch * 2 for ch in h)
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    a = int(h[6:8], 16) if len(h) == 8 else 255
    return r, g, b, a


def rgba_hex(px):
    r, g, b, a = px
    return '#%02x%02x%02x' % (r, g, b) if a == 255 else '#%02x%02x%02x%02x' % (r, g, b, a)


def load(path):
    return Image.open(path).convert('RGBA')


def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, 'PNG')


def norm(img):
    """Pixels with fully transparent ones collapsed to (0,0,0,0), so 'same picture' ignores invisible colour."""
    mask = img.getchannel('A').point(lambda v: 255 if v else 0)
    out = Image.new('RGBA', img.size, (0, 0, 0, 0))
    out.paste(img, mask=mask)
    return out.tobytes()


def same_pixels(a, b):
    return a.size == b.size and norm(a) == norm(b)


# ------------------------------------------------------------------ sources

def sprite_image(spr):
    w, h, px = spr.canvas()
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    for (x, y), col in px.items():
        img.putpixel((x, y), hex_rgba(col))
    return img


def op_draw(module, function, out, args=None, kwargs=None):
    mod = importlib.import_module(module)
    fn = getattr(mod, function, None)
    if not callable(fn):
        raise ValueError('%s.py has no function %s()' % (module, function))
    res = fn(*(args or []), **(kwargs or {}))
    from sheet import TileSheet
    from spriteart import Sprite
    catalog = None
    if isinstance(res, TileSheet):
        img = sprite_image(res.compose())
        catalog = json.dumps(res.catalog(), indent=1)  # the same bytes TileSheet.write_catalog writes
    elif isinstance(res, Sprite):
        img = sprite_image(res)
    elif isinstance(res, Image.Image):
        img = res.convert('RGBA')
    else:
        raise ValueError('%s.%s() returned %s, expected a Sprite, TileSheet or PIL image' % (module, function, type(res).__name__))
    save(img, out)
    return {'width': img.width, 'height': img.height, 'catalog': catalog}


def aseprite_binary():
    """Aseprite as configured for pixel-mcp (npm run doctor), or $ASEPRITE; None when it isn't set up."""
    path = os.environ.get('ASEPRITE')
    if not path:
        try:
            path = json.load(open(os.path.expanduser('~/.config/pixel-mcp/config.json'))).get('aseprite_path')
        except (OSError, ValueError):
            path = None
    return path if path and os.path.exists(path) else None


def op_read_aseprite(src, out, frame=0, layer=''):
    """Flatten one frame of a hand-drawn .aseprite (read-only) to a PNG: with the Aseprite CLI when it is set up,
    else with aseprite_file.py, which reads the subset of the format the repo uses."""
    frame = int(frame or 0)
    ase = aseprite_binary()
    if ase:
        tmp = tempfile.mkdtemp()
        try:
            png = os.path.join(tmp, 'out.png')
            cmd = [ase, '-b'] + (['--layer', layer] if layer else []) + ['--frame-range', '%d,%d' % (frame, frame), src,
                                                                        '--save-as', png]
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
            if res.returncode or not os.path.exists(png):
                raise RuntimeError('aseprite could not export %s: %s' % (src, (res.stderr or res.stdout).strip()))
            img = load(png)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        via = 'aseprite'
    else:
        from aseprite_file import read
        img = read(src, frame, layer)
        via = 'reader'
    save(img, out)
    return {'width': img.width, 'height': img.height, 'via': via}


# ------------------------------------------------------------------ levels

def tile_summary(name, doc):
    layers = [ly for ly in doc['layers'] if ly['type'] == 'tilelayer']
    names = ', '.join(ly['name'] + ('*' if any(p['name'] == 'collider' and p['value'] for p in ly.get('properties', []))
                                    else '') for ly in layers)
    markers = sum(1 for ly in layers if ly['name'].startswith('markers') for t in ly['data'] if t)
    return '%s: %d×%d tiles · %s · %d marker tiles' % (name, doc['width'], doc['height'], names, markers)


def room_summary(doc):
    count = {}
    for ly in doc['layers']:
        for o in ly.get('objects', []):
            k = o['properties'].get('type', '?')
            count[k] = count.get(k, 0) + 1
    return 'room %d×%d tiles · %s' % (doc['width'], doc['height'], ', '.join('%d %s' % (n, k) for k, n in count.items()))


def finish_level(doc, name, preview, out_preview, catalog=None):
    from tilemaplib import game_catalog
    save(preview, out_preview)
    return {
        'map': json.dumps(doc),  # the same bytes json.dump wrote when the builders wrote their own files
        'catalog': json.dumps(game_catalog(catalog)) if catalog else None,
        'summary': tile_summary(name, doc) if catalog else room_summary(doc),
    }


def op_level(module, function, out_preview, name='', args=None, kit=None, catalog=None, sprites=None):
    """Call a level builder with the wired-in kit (and props, for rooms). A tilemaplib.Level becomes a tile level
    named `name`; a dict is a finished room document (interiorlib.room)."""
    import interiorlib
    import tilemaplib
    from tilemaplib import Level, render
    kit_img = load(kit) if kit else None
    cat = json.loads(catalog) if catalog else None
    tilemaplib.use_kit(kit_img if cat else None, cat)
    interiorlib.use_sprites({k: load(v) for k, v in (sprites or {}).items()}, kit_img)
    try:
        mod = importlib.import_module(module)
        fn = getattr(mod, function, None)
        if not callable(fn):
            raise ValueError('%s.py has no function %s()' % (module, function))
        res = fn(*(args or []))
        if isinstance(res, Level):
            if not cat:
                raise ValueError('%s.%s() builds a tile level: connect the tile kit (image and catalog)' % (module, function))
            if not name:
                raise ValueError('a tile level needs a name (the file stem, e.g. street)')
            doc = res.doc(name)
            return finish_level(doc, name, render(list(res.layers.values()), res.width, res.height, kit_img, cat['tile']),
                                out_preview, cat)
        if isinstance(res, dict):
            return finish_level(res, name, interiorlib.render(res), out_preview)
        raise ValueError('%s.%s() returned %s, expected a tilemaplib.Level or a room dict' % (module, function, type(res).__name__))
    finally:
        tilemaplib.use_kit(None, None)
        interiorlib.use_sprites({}, None)


def op_import_map(src, name, kit, catalog, out_preview):
    """A Sprite Fusion export (zip), matched tile by tile against the wired-in kit."""
    import tilemaplib
    from import_map import import_export
    kit_img, cat = load(kit), json.loads(catalog)
    width, height, layers = import_export(src, kit_img, cat)
    tilemaplib.use_kit(kit_img, cat)
    try:
        doc = tilemaplib.level_doc(name, None, width, height, layers)
    finally:
        tilemaplib.use_kit(None, None)
    return finish_level(doc, name, tilemaplib.render(layers, width, height, kit_img, cat['tile']), out_preview, cat)


def op_tile_guide(src, catalog, out, scale=3):
    from tile_guide import guide
    img = guide(load(src), json.loads(catalog), int(scale or 3))
    save(img, out)
    return {'width': img.width, 'height': img.height}


def op_palette():
    from spriteart import P
    return {'colors': dict(P)}


def op_info(src):
    img = Image.open(src)
    return {'width': img.width, 'height': img.height}


# ------------------------------------------------------------------ image ops (one image in, one out unless noted)

def downscale(img, width=0, height=0, method='nearest', **_):
    w, h = int(width or 0), int(height or 0)
    if not w and not h:
        raise ValueError('downscale needs a width or a height')
    if not w:
        w = max(1, round(img.width * h / img.height))
    if not h:
        h = max(1, round(img.height * w / img.width))
    resample = {'nearest': Image.NEAREST, 'area': Image.BOX, 'bilinear': Image.BILINEAR}[method]
    if resample is Image.BOX:
        # Average in premultiplied alpha so transparent pixels don't bleed their (often white) colour into edges
        return img.convert('RGBa').resize((w, h), resample).convert('RGBA')
    return img.resize((w, h), resample)


def redmean(a, b):
    rm = (a[0] + b[0]) / 2
    dr, dg, db = a[0] - b[0], a[1] - b[1], a[2] - b[2]
    return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db


BAYER4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]


def quantize(img, palette=(), alpha_threshold=128, dither='none', max_colors=0, **_):
    cols = [hex_rgba(c)[:3] for c in palette]
    if not cols:
        raise ValueError('quantize needs a palette')
    out = Image.new('RGBA', img.size, (0, 0, 0, 0))
    src = img.load()
    dst = out.load()
    memo = {}

    def nearest(rgb, choices):
        key = (rgb, len(choices))
        if key not in memo:
            memo[key] = min(choices, key=lambda c: redmean(rgb, c))
        return memo[key]

    choices = cols
    if max_colors and max_colors < len(cols):
        # Keep the palette colours the picture actually leans on most
        counts = {}
        for y in range(img.height):
            for x in range(img.width):
                p = src[x, y]
                if p[3] >= alpha_threshold:
                    c = nearest(p[:3], cols)
                    counts[c] = counts.get(c, 0) + 1
        choices = sorted(counts, key=lambda c: -counts[c])[:int(max_colors)] or cols
    for y in range(img.height):
        for x in range(img.width):
            r, g, b, a = src[x, y]
            if a < alpha_threshold:
                continue
            if dither == 'ordered':
                t = (BAYER4[y % 4][x % 4] / 16 - 0.5) * 24
                r, g, b = (max(0, min(255, int(v + t))) for v in (r, g, b))
            dst[x, y] = nearest((r, g, b), choices) + (255,)
    return out


def outline(img, color='#121114', pad=True, diagonal=False, **_):
    p = 1 if pad else 0
    base = Image.new('RGBA', (img.width + 2 * p, img.height + 2 * p), (0, 0, 0, 0))
    base.paste(img, (p, p))
    src = base.load()
    out = base.copy()
    dst = out.load()
    ring = hex_rgba(color)
    steps = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    if diagonal:
        steps += [(1, 1), (1, -1), (-1, 1), (-1, -1)]
    for y in range(base.height):
        for x in range(base.width):
            if src[x, y][3]:
                continue
            for dx, dy in steps:
                nx, ny = x + dx, y + dy
                if 0 <= nx < base.width and 0 <= ny < base.height and src[nx, ny][3]:
                    dst[x, y] = ring
                    break
    return out


def remove_bg(img, mode='corners', color='#ffffff', tolerance=24, **_):
    out = img.copy()
    px = out.load()
    w, h = out.size

    def close(a, b):
        return max(abs(a[i] - b[i]) for i in range(3)) <= tolerance

    if mode == 'color':
        key = hex_rgba(color)
        for y in range(h):
            for x in range(w):
                if close(px[x, y], key):
                    px[x, y] = (0, 0, 0, 0)
        return out
    # Flood from the four corners through pixels close to the corner colour: removes a backdrop, keeps enclosed areas
    seen = set()
    for sx, sy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        key = img.getpixel((sx, sy))
        stack = [(sx, sy)]
        while stack:
            x, y = stack.pop()
            if (x, y) in seen or not (0 <= x < w and 0 <= y < h):
                continue
            seen.add((x, y))
            if px[x, y][3] and not close(px[x, y], key):
                continue
            px[x, y] = (0, 0, 0, 0)
            stack += [(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)]
    return out


def crop(img, mode='trim', x=0, y=0, width=0, height=0, padding=0, **_):
    if mode == 'trim':
        box = img.getbbox() or (0, 0, 1, 1)
    else:
        box = (int(x), int(y), int(x) + int(width or img.width), int(y) + int(height or img.height))
    out = img.crop(box)
    pad = int(padding or 0)
    if pad:
        big = Image.new('RGBA', (out.width + 2 * pad, out.height + 2 * pad), (0, 0, 0, 0))
        big.paste(out, (pad, pad))
        out = big
    return out


def scale(img, factor=3, **_):
    k = int(factor)
    if k < 1:
        raise ValueError('scale factor must be a whole number >= 1')
    return img if k == 1 else img.resize((img.width * k, img.height * k), Image.NEAREST)


SINGLE = {'downscale': downscale, 'quantize': quantize, 'outline': outline, 'remove_bg': remove_bg, 'crop': crop,
          'scale': scale}


def op_image(kind, srcs, dst, params):
    imgs = [load(s) for s in srcs]
    if kind in SINGLE:
        out = SINGLE[kind](imgs[0], **params)
    elif kind == 'sheet':
        out = sheet(imgs, **params)
    elif kind == 'compose':
        out = compose(imgs, **params)
    else:
        raise ValueError('unknown image op ' + kind)
    save(out, dst)
    return {'width': out.width, 'height': out.height}


def sheet(frames, cols=0, cell_width=0, cell_height=0, gap=0, **_):
    """Frames left to right, wrapping after `cols`, each in a cell the size of the largest frame unless given."""
    n = len(frames)
    cols = int(cols) or n
    rows = (n + cols - 1) // cols
    cw = int(cell_width) or max(f.width for f in frames)
    ch = int(cell_height) or max(f.height for f in frames)
    g = int(gap)
    out = Image.new('RGBA', (cols * cw + (cols - 1) * g, rows * ch + (rows - 1) * g), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        out.alpha_composite(f, ((i % cols) * (cw + g), (i // cols) * (ch + g)))
    return out


def compose(layers, x=0, y=0, **_):
    """The first image is the base; the rest go on top at (x, y)."""
    out = layers[0].copy()
    for layer in layers[1:]:
        out.alpha_composite(layer, (int(x), int(y)))
    return out


# ------------------------------------------------------------------ outputs

def op_write(src, dst, scale_by=1):
    """Write the shipped PNG, unless the file already holds exactly these pixels (keeps git quiet). At scale 1 the
    source bytes are copied as they are, so a carried-over file (source.file) ships byte for byte."""
    img = scale(load(src), scale_by)
    if os.path.exists(dst):
        try:
            if same_pixels(load(dst), img):
                return {'changed': False, 'width': img.width, 'height': img.height}
        except OSError:
            pass
    if int(scale_by) == 1:
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(src, dst)
    else:
        save(img, dst)
    return {'changed': True, 'width': img.width, 'height': img.height}


def op_write_text(text, dst):
    if os.path.exists(dst) and open(dst, encoding='utf8', newline='').read() == text:
        return {'changed': False}
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, 'w', encoding='utf8', newline='') as f:
        f.write(text)
    return {'changed': True}


_mcp = None


def op_aseprite(src, dst):
    """Push a native-resolution PNG into Aseprite and save it as an editable .aseprite.

    Same calls as spriteart.Studio.make: only draw_pixels, and the first batch includes the canvas corners, which
    sidesteps pixel-mcp's offset-cel quirk (CLAUDE.md)."""
    global _mcp
    if _mcp is None:
        from pixelmcp import PixelMcp
        try:
            _mcp = PixelMcp()
        except SystemExit as e:  # pixelmcp exits when the plugin is missing
            raise RuntimeError(str(e))
    img = load(src)
    w, h = img.size
    path = _mcp.call('create_canvas', width=w, height=h, color_mode='rgb')['file_path']
    data = img.load()
    items = [{'x': x, 'y': y, 'color': rgba_hex(data[x, y])} for y in range(h) for x in range(w) if data[x, y][3]]
    corners = [{'x': 0, 'y': 0, 'color': '#00000000'}, {'x': w - 1, 'y': h - 1, 'color': '#00000000'}]
    for i in range(0, max(len(items), 1), 2000):
        chunk = items[i:i + 2000]
        if i == 0:
            chunk = corners + chunk
        _mcp.call('draw_pixels', sprite_path=path, layer_name='Layer 1', frame_number=1, pixels=chunk)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    _mcp.call('save_as', sprite_path=path, output_path=dst)
    return {'path': dst}


OPS = {
    'draw': op_draw,
    'read_aseprite': op_read_aseprite,
    'level': op_level,
    'import_map': op_import_map,
    'tile_guide': op_tile_guide,
    'palette': op_palette,
    'info': op_info,
    'image': op_image,
    'write': op_write,
    'write_text': op_write_text,
    'aseprite': op_aseprite,
    'ping': lambda: {'pong': True},
}


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        msg = json.loads(line)
        rid = msg.pop('id', None)
        op = msg.pop('op', None)
        try:
            if op not in OPS:
                raise ValueError('unknown op %r' % op)
            reply = {'id': rid, 'ok': True, 'result': OPS[op](**msg)}
        except Exception as e:  # report and keep serving
            traceback.print_exc(file=sys.stderr)
            reply = {'id': rid, 'ok': False, 'error': '%s: %s' % (type(e).__name__, e)}
        PROTO.write(json.dumps(reply) + '\n')
        PROTO.flush()
    if _mcp is not None:
        _mcp.close()


if __name__ == '__main__':
    main()
