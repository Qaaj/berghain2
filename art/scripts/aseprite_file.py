"""Flattens one frame of a .aseprite file to a PIL image, for the pipeline's source.aseprite node.

The worker exports through the Aseprite CLI when Aseprite is set up (npm run doctor) and falls back to this reader
otherwise, so a clone without Aseprite still builds the hand-drawn assets. It covers what the repo's files use:
RGBA, greyscale and indexed sprites, image and linked cels, layer groups, layer and cel opacity, normal blending.
Anything else (other blend modes, tilemap layers) raises, so a file it can't read never ships wrong.
Format: https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md
"""
import struct
import zlib

from PIL import Image

LAYER, CEL, PALETTE, OLD_PALETTE = 0x2004, 0x2005, 0x2019, 0x0004


def _string(data, at):
    n = struct.unpack_from('<H', data, at)[0]
    return data[at + 2:at + 2 + n].decode('utf8'), at + 2 + n


def read(path, frame=0, layer=''):
    data = open(path, 'rb').read()
    (_, magic, frames, w, h, depth, flags) = struct.unpack_from('<IHHHHHI', data, 0)
    if magic != 0xA5E0:
        raise ValueError('%s is not an .aseprite file' % path)
    if not 0 <= frame < frames:
        raise ValueError('%s has frames 0-%d, not %d' % (path, frames - 1, frame))
    transparent = data[28]
    layer_opacity_valid = flags & 1
    layers, palette, cels = [], {}, {}  # cels: (frame, layer) -> image or ('link', frame)
    at = 128
    for f in range(frames):
        size, fmagic, old_chunks, _dur = struct.unpack_from('<IHHH', data, at)
        if fmagic != 0xF1FA:
            raise ValueError('%s: bad frame header' % path)
        new_chunks = struct.unpack_from('<I', data, at + 12)[0]
        chunks = new_chunks or old_chunks
        c = at + 16
        for _ in range(chunks):
            csize, ctype = struct.unpack_from('<IH', data, c)
            body = c + 6
            if ctype == LAYER:
                lflags, ltype, child, _dw, _dh, blend, opacity = struct.unpack_from('<HHHHHHB', data, body)
                name, _ = _string(data, body + 16)
                if ltype == 2:
                    raise ValueError('%s: tilemap layers are not supported; export it with Aseprite' % path)
                layers.append({'name': name, 'visible': bool(lflags & 1), 'group': ltype == 1, 'child': child,
                               'blend': blend, 'opacity': opacity if layer_opacity_valid else 255})
            elif ctype == CEL:
                li, x, y, opacity, ctype2 = struct.unpack_from('<HhhBH', data, body)
                p = body + 16
                if ctype2 == 1:
                    cels[(f, li)] = ('link', struct.unpack_from('<H', data, p)[0], x, y, opacity)
                elif ctype2 in (0, 2):
                    cw, ch = struct.unpack_from('<HH', data, p)
                    raw = data[p + 4:c + csize]
                    if ctype2 == 2:
                        raw = zlib.decompress(raw)
                    cels[(f, li)] = (raw, cw, ch, x, y, opacity)
                else:
                    raise ValueError('%s: tilemap cels are not supported; export it with Aseprite' % path)
            elif ctype == PALETTE:
                _n, first, last = struct.unpack_from('<III', data, body)
                p = body + 20
                for i in range(first, last + 1):
                    eflags, r, g, b, a = struct.unpack_from('<HBBBB', data, p)
                    p += 6
                    if eflags & 1:
                        _, p = _string(data, p)
                    palette[i] = (r, g, b, a)
            c += csize
        at += size

    def cel_image(raw, cw, ch):
        if depth == 32:
            return Image.frombytes('RGBA', (cw, ch), raw[:cw * ch * 4])
        if depth == 16:
            return Image.frombytes('LA', (cw, ch), raw[:cw * ch * 2]).convert('RGBA')
        img = Image.new('RGBA', (cw, ch))
        img.putdata([(0, 0, 0, 0) if i == transparent else palette.get(i, (0, 0, 0, 255)) for i in raw[:cw * ch]])
        return img

    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    parents = []  # visibility/opacity of the enclosing groups, by child level
    for li, ly in enumerate(layers):
        parents = parents[:ly['child']]
        shown = ly['visible'] and all(v for v, _ in parents)
        alpha = ly['opacity'] / 255
        for _, a in parents:
            alpha *= a
        if ly['group']:
            parents.append((ly['visible'], ly['opacity'] / 255))
            continue
        if not shown or (layer and ly['name'] != layer):
            continue
        cel = cels.get((frame, li))
        if cel and cel[0] == 'link':
            _, src, x, y, opacity = cel
            linked = cels.get((src, li))
            cel = linked[:3] + (x, y, opacity) if linked else None
        if not cel:
            continue
        if ly['blend'] != 0:
            raise ValueError('%s: layer %r uses a blend mode other than normal; export it with Aseprite' % (path, ly['name']))
        raw, cw, ch, x, y, opacity = cel
        img = cel_image(raw, cw, ch)
        k = alpha * opacity / 255
        if k < 1:
            img.putalpha(img.getchannel('A').point(lambda v: round(v * k)))
        layer_img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        layer_img.paste(img, (x, y))
        out.alpha_composite(layer_img)
    return out
