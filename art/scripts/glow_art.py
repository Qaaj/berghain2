"""Glow sheets: what gives off light in each tile kit, and how.

A glow sheet has the same layout as its kit's tile sheet, but keeps only the pixels that shine (lit windows, neon,
lamp fittings, screens). The alpha says how they behave; src/systems/levelglow.ts reads it (GLOW there must match) and
spreads the light over the level, src/systems/nightlight.ts keeps the pixels themselves bright in the dark.

The pipelines `street`, `fhain` and `ubahn` write them to public/assets/tilemaps/<level>_glow.png (native 16px tiles).
A new block that should shine needs a rule in the kit's list below; without one it is only lit by what's around it.
"""
from fnmatch import fnmatch

import fhain_art
import street_art
import street_props
import ubahn_art
from sheet import TileSheet
from spriteart import c

STEADY = 255   # shines and lights its surroundings
TV = 224       # flickers like a television
NEON = 192     # a sign with a loose connection: drops out now and then
FITTING = 160  # a small lamp that throws far more light than its size suggests
BEAT = 128     # pulses with the kick drum (the Berghain's windows)
SPOT = 96      # bright itself, no light around it (its light, if any, is a moving one the scene adds)
PAINT = 64     # fluorescent paint: a bit brighter than its surroundings, no light of its own

WARM = ('#f2c668', '#e0a845', '#cc8a35')


def cols(*names):
    """These exact colours, wherever they are in the block."""
    want = {c(n).lower() for n in names}
    return lambda x, y, col: col.lower() in want


def box(x0, y0, w, h, *names):
    """Everything in a rectangle, or only the given colours in it."""
    inside = cols(*names) if names else (lambda x, y, col: True)
    return lambda x, y, col: x0 <= x < x0 + w and y0 <= y < y0 + h and inside(x, y, col)


def window_of_shop(top):
    """The display window, the door glass and the side window of a shopfront; an awning hangs down to y 24."""
    parts = (box(5, top, 54, 55 - top), box(66, max(18, top), 12, 56 - max(18, top)), box(84, 24, 8, 31))
    return lambda x, y, col: any(p(x, y, col) for p in parts)


def shop(name, sign, sign_class=STEADY, awning=False):
    return [('shop_' + name, box(0, 0, 96, 16, sign), sign_class), ('shop_' + name, window_of_shop(24 if awning else 22), STEADY)]


AMPEL_ON = cols(*[col for _, col, glow in street_props.AMPEL_LAMPS], *[glow for _, col, glow in street_props.AMPEL_LAMPS], '#fff4e0')

# (block name pattern, which pixels, how they shine); the first rule that takes a pixel wins
HOUSES = [
    ('window_tv', cols('#2f5f9a', '#8ec5ff'), TV),
    ('window_curtain', cols(*WARM, '#c9566e'), STEADY),
    ('window_*', cols(*WARM), STEADY),
    ('dormer', cols(*WARM), STEADY),
    ('door_apt_brown', cols('#e0a845'), STEADY),
    ('passage', cols('#c6a455', '#f0d58a', '#5e4a28', '#3a2e1c'), STEADY),
]
FURNITURE = [
    ('lamp', cols('#f0d070', '#fff4b8'), SPOT),
    ('ubahn_entrance', box(28, 22, 8, 2, '#f0d070'), FITTING),
    ('ubahn_entrance', box(2, 8, 26, 24, '#134ae0', '#ffffff'), STEADY),
    ('tree*', cols('#ffd878'), STEADY),
    ('lights', cols('#ffe08a', '#fff4b8'), FITTING),
    ('normaluhr', cols('#fff4d0'), STEADY),
    ('fire_bin_art', cols('#ff7a1c', '#ff9d2c', '#ffd23c'), STEADY),
]
GRAFFITI = [
    ('mural_bear', lambda x, y, col: True, PAINT),
    ('tag_rave', cols('#ff71f0'), PAINT),
    ('tag_toy', cols('#71faff'), PAINT),
    ('tag_kotti', cols('#d2d631'), PAINT),
    ('tag_star', cols('#ffd23c'), PAINT),
    ('tag_spiral', cols('#71faff'), PAINT),
    ('shop_closed', box(5, 22, 54, 34, '#ff71f0'), PAINT),
]
SHOPS = [
    *shop('spati', '#ff71f0'),
    *shop('doener', '#ffb000', awning=True),
    *shop('kneipe', '#e08a3c', NEON, awning=True),
    *shop('friseur', '#71faff'),
    *shop('kiosk', '#ffffff', awning=True),
    *shop('handy', '#71faff', NEON),
    *shop('apotheke', '#12ff00'),
    *shop('dj', '#71faff', NEON),
]
BERGHAIN = [
    ('berghain', box(215, 159, 6, 2), FITTING),
    ('berghain', box(18, 39, 320, 106, '#4a1f5a', '#763190', '#5a2a1c', '#90432c', '#2a1f4a', '#433176'), BEAT),
]
STATION = [
    ('ceiling_lamp', cols('#f4f1d0', '#ffffff', '#e8fff4'), FITTING),
    ('lamp_hang', cols('#f4f1d0', '#ffffff'), FITTING),
    ('stairs_exit', cols('#fff4c0'), STEADY),
    ('stairs_exit', box(4, 4, 40, 11), STEADY),
    ('sign_exit', box(0, 3, 32, 11), STEADY),
    ('station_sign_*', lambda x, y, col: y >= 2 and col.lower() != '#5b5a5a', SPOT),
    ('sign_u*', cols('#ffffff'), SPOT),
    ('departure_board', cols('#ffb000', '#cc8a00'), STEADY),
    ('clock', cols('#f0ece0'), STEADY),
    ('ticket_machine', box(6, 13, 12, 11), STEADY),
    ('ticket_machine', box(6, 29, 6, 1), STEADY),
    ('vending_*', box(3, 2, 10, 14), STEADY),
    ('ad_*', box(1, 1, 14, 30), SPOT),              # the train stops in front of them, so no light on that
]


def glow(kit, rules):
    """The kit's sheet with only its shining pixels, each with its class as alpha."""
    out = TileSheet(cols=kit.cols)
    starts = {i for i in kit._breaks}
    # Every phase of the traffic light is one drawing, so whichever lamp is on is found lit (a lamp that is off has
    # another colour and stays dark)
    ampel = {xy: col for b in kit.blocks if b.name.startswith('ampel_') for xy, col in b.sprite.p.items() if AMPEL_ON(*xy, col)}
    for i, b in enumerate(kit.blocks):
        if i in starts:
            out.group(b.group)
        s = out.add(b.name, b.w, b.h)
        if b.name.startswith('ampel_'):
            for xy, col in ampel.items():
                s.p[xy] = '%s%02x' % (col, SPOT)
            continue
        mine = [(pick, kind) for pattern, pick, kind in rules if fnmatch(b.name, pattern)]
        for (x, y), col in b.sprite.p.items():
            kind = next((k for pick, k in mine if pick(x, y, col)), None)
            if kind:
                s.p[(x, y)] = col if kind == 255 else '%s%02x' % (col, kind)
    return out


def street():
    return glow(street_art.build(), HOUSES + FURNITURE + SHOPS + GRAFFITI)


def fhain():
    return glow(fhain_art.build(), HOUSES + FURNITURE + BERGHAIN + GRAFFITI)


def ubahn(theme):
    return glow(ubahn_art.build(theme), STATION + GRAFFITI)
