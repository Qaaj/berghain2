"""Reads a map exported from the Sprite Fusion tilemap editor, for the pipeline's source.sprite_fusion node.

    npm run import-map -- <level> <map.zip>     copies the zip to art/maps/<level>.zip and wires it in

Works with the Phaser/TMX-style Tiled JSON export and with Sprite Fusion's own JSON export. Tiles are matched
to the master tileset (the tile kit wired into the node) by their pixels, so tile ids may differ in the export
and it still lands right. Layers keep their names and their `collider` flag.
"""
import json
import os
import shutil
import tempfile
import zipfile

from PIL import Image

from tilemaplib import is_blank, tile_images, tile_key

FLIP_MASK = 0x1FFFFFFF


def find(folder, name):
    for root, _, files in os.walk(folder):
        if name in files:
            return os.path.join(root, name)
    raise ValueError('%s not found in the export' % name)


def collider_flag(layer):
    props = layer.get('properties')
    if isinstance(props, list):
        return any(p.get('name') == 'collider' and p.get('value') for p in props)
    if isinstance(props, dict):
        return bool(props.get('collider'))
    return bool(layer.get('collider'))


def read_export(map_json, sheet_img):
    """Returns (width, height, tile_size, [(name, collider, {(x, y): exported_id})])."""
    if 'tileSize' in map_json:                                   # Sprite Fusion JSON
        w, h, t = map_json['mapWidth'], map_json['mapHeight'], map_json['tileSize']
        layers = [(ly['name'], bool(ly.get('collider')), {(tl['x'], tl['y']): int(tl['id']) for tl in ly['tiles']})
                  for ly in map_json['layers']]
        return w, h, t, layers
    w, h, t = map_json['width'], map_json['height'], map_json['tilewidth']
    first = min(ts.get('firstgid', 1) for ts in map_json['tilesets'])
    layers = []
    for ly in map_json['layers']:
        if ly.get('type') != 'tilelayer':
            continue
        cells = {}
        for i, gid in enumerate(ly['data']):
            gid &= FLIP_MASK
            if gid:
                cells[(i % w, i // w)] = gid - first
        layers.append((ly['name'], collider_flag(ly), cells))
    return w, h, t, layers


def import_export(source, master, catalog):
    """Canonical (width, height, layers) of the export at `source` (a .zip or a folder), in the kit's tile ids."""
    mt = catalog['tile']
    by_key = {}
    for i, img in enumerate(tile_images(master, mt)):
        if not is_blank(img):
            by_key.setdefault(tile_key(img), i)

    tmp = None
    try:
        if source.endswith('.zip'):
            tmp = tempfile.mkdtemp()
            zipfile.ZipFile(source).extractall(tmp)
            source = tmp
        map_json = json.load(open(find(source, 'map.json')))
        sheet = Image.open(find(source, 'spritesheet.png')).convert('RGBA')
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    width, height, t, layers = read_export(map_json, sheet)
    if t != mt:
        raise ValueError('tile size in the export is %d, the kit uses %d' % (t, mt))
    exported = tile_images(sheet, t)

    remap, missing = {}, set()
    out_layers = []
    for lname, collider, cells in layers:
        data = [-1] * (width * height)
        for (x, y), eid in cells.items():
            if eid not in remap:
                img = exported[eid] if 0 <= eid < len(exported) else None
                remap[eid] = -1 if img is None or is_blank(img) else by_key.get(tile_key(img), None)
            cid = remap[eid]
            if cid is None:
                missing.add(eid)
                continue
            data[y * width + x] = cid
        out_layers.append({'name': lname, 'collider': collider, 'data': data})
    if missing:
        raise ValueError('%d tile(s) in the export are not in the tile kit (ids %s). Did you edit the tileset '
                         'image? Re-import the original from art/tilesets/.' % (len(missing), sorted(missing)[:10]))
    return width, height, out_layers
