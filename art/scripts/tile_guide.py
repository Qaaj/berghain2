"""Labelled guide of a tile kit: every block outlined and named, on a dark backdrop.

The pipelines write art/tilesets/<kit>_guide.png with it (op.tile_guide, npm run art). For a quick look at a kit
without running them:  python3 art/scripts/tile_guide.py <kit> [scale] [rows per slice]
which writes into .graph-cache/tile_guide/ (git-ignored).
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def guide(sheet, cat, scale=3):
    t = cat['tile']
    bg = Image.new('RGBA', (sheet.width, sheet.height), (58, 46, 52, 255))
    bg.alpha_composite(sheet)
    big = bg.resize((sheet.width * scale, sheet.height * scale), Image.NEAREST)
    dr = ImageDraw.Draw(big)
    font = ImageFont.load_default()
    for n, b in cat['blocks'].items():
        x0, y0 = b['x'] * t * scale, b['y'] * t * scale
        dr.rectangle([x0, y0, x0 + b['w'] * t * scale - 1, y0 + b['h'] * t * scale - 1], outline=(255, 255, 0, 255))
        label = n.replace('_', ' ')
        tw = dr.textlength(label, font=font)
        dr.rectangle([x0 + 1, y0 + 1, x0 + 3 + tw, y0 + 12], fill=(0, 0, 0, 200))
        dr.text((x0 + 2, y0 + 1), label, fill=(255, 255, 255, 255), font=font)
    return big


if __name__ == '__main__':
    name = sys.argv[1] if len(sys.argv) > 1 else 'neukoelln_street'
    scale = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    d = os.path.join(ROOT, 'art', 'tilesets')
    cat = json.load(open(os.path.join(d, name + '.json')))
    big = guide(Image.open(os.path.join(d, name + '.png')).convert('RGBA'), cat, scale)
    out_dir = os.path.join(ROOT, '.graph-cache', 'tile_guide')
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, name + '.png')
    big.save(out)
    print(out, big.size)
    if len(sys.argv) > 3:  # slices for quick viewing
        rows, t = int(sys.argv[3]), cat['tile']
        for i in range(0, big.height // (t * scale), rows):
            big.crop((0, i * t * scale, big.width, min(big.height, (i + rows) * t * scale))).save(
                os.path.join(out_dir, '%s_slice_%02d.png' % (name, i // rows)))
