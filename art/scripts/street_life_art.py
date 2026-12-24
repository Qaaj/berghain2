"""Draws what moves on the streets: passers-by, a dog, cyclists, cars, pigeons, a rat, the street cat, the people behind
the lit windows, the Döner spit, and the regulars on the plaza.

Each function returns one sheet of equal frames, everything facing right (the game flips it), feet on the bottom row.
The `street_life` pipeline writes them to public/assets/street/*.png at 3x. src/systems/street/ plays them: the frame
numbers there and the rows and columns here have to match.
"""
import street_art
from glow_art import WARM
from spriteart import Sprite, c, shade
from street_props import bike, car as car_body

SKIN, SKIN_LO = '#d28c6b', '#a8694e'
DARK = '#121114'


def sheet(cells, w, h, cols):
    """Frames in reading order on one sheet."""
    s = Sprite(w * cols, h * ((len(cells) + cols - 1) // cols), outline=False)
    for i, f in enumerate(cells):
        s.blit(f, (i % cols) * w, (i // cols) * h)
    return s


def limb(s, x0, y0, x1, y1, w, col):
    """A leg or a sleeve: a line `w` px wide."""
    for dx in range(w):
        s.line(x0 + dx, y0, x1 + dx, y1, col)


# ---------------------------------------------------------------- passers-by
PW, PH = 32, 44
BASE = PH - 1
STAND = 8                                                  # after the 8 frames of a walk
# Where a foot is in each frame, relative to the hip: 4 frames on the ground going back, 4 in the air coming forward
STEP = [(5, 0), (2, 0), (0, 0), (-3, 0), (-5, 0), (-4, 3), (0, 3), (4, 2)]

PEOPLE = [
    dict(hair='#262525', top='#262525', pants='#1a1919', shoes='#3c3a3a', shades=True, bumbag='#c43a27', bottle=True),
    dict(hair='#4a321f', long=True, top='#c6a03c', coat=5, pants='#2c3444', shoes='#dcd6c6', phone=True),
    dict(hair='#a9a7a7', scarf='#8f1c26', top='#8f8467', coat=8, pants='#4a321f', shoes='#262525', trolley=True),
    dict(hair='#a97b4f', cap='#d93532', top='#3460d9', pants='#8a7a5a', shoes='#f0ece0', pack='#2f5550', suitcase='#d26ba0'),
    dict(hair='#6b4a2f', beanie='#c46927', top='#4d6350', coat=3, pants='#2c3444', shoes='#6b4a2f', beard=True, lead=True),
    dict(hair='#d26ba0', top='#356059', pants='#5b5a5a', shoes='#121114', phones='#f0ece0', tote='#dcd6c6'),
]


def leg(s, hx, hy, step, col, shoe):
    fx, lift = step
    foot, ankle = hx + fx, BASE - 2 - lift
    kx = hx + round(fx / 2) + (2 if lift else 1 if fx > 0 else 0)
    ky = (hy + ankle) // 2
    limb(s, hx, hy, kx, ky, 3, col)
    limb(s, kx, ky, foot, ankle, 3, col)
    if fx <= -4:                                           # heel up, pushing off
        s.rect(foot - 1, ankle, 3, 3, shoe)
    else:
        s.rect(foot, ankle + 1, 5, 2, shoe)


def person(look, frame, umbrella=False):
    s = Sprite(PW, PH, outline=False)
    standing = frame == STAND
    near = (0, 0) if standing else STEP[frame]
    far = (1, 0) if standing else STEP[(frame + 4) % 8]
    bob = 0 if standing or frame % 4 in (2, 3) else 1      # lowest when both feet are down
    cx, y = 14, 13 + bob                                   # left edge of the head, top of the hair
    top, lo, hi = look['top'], shade(look['top'], 0.7), shade(look['top'], 1.3)
    sh, hip = y + 8, y + 17
    swing = 0 if standing else round(near[0] * 0.8)

    # Behind the body: luggage and the far arm and leg
    if look.get('suitcase') or look.get('trolley'):
        col = look.get('suitcase') or '#3a5a7a'
        s.line(cx - 1, hip - 1, cx - 8, BASE - 12, '#807e7e')
        s.rect(cx - 12, BASE - 12, 7, 11, col)
        s.vline(cx - 12, BASE - 12, 11, shade(col, 1.25)); s.vline(cx - 9, BASE - 11, 9, shade(col, 0.75))
        s.set(cx - 11, BASE - 1, DARK); s.set(cx - 7, BASE - 1, DARK)
        s.set(cx - 11, BASE, DARK); s.set(cx - 7, BASE, DARK)
    if not look.get('busy'):
        limb(s, cx + 2, sh + 1, cx + 2 + swing, sh + 9, 2, lo)
        s.rect(cx + 2 + swing, sh + 9, 2, 2, SKIN_LO)
    leg(s, cx + 1, hip, far, shade(look['pants'], 0.7), shade(look['shoes'], 0.7))
    leg(s, cx + 1, hip, near, look['pants'], look['shoes'])

    # Body
    s.rect(cx, sh, 6, 10, top)
    s.rect(cx - 1, sh + 1, 1, 7, top)
    s.vline(cx + 5, sh + 1, 8, hi); s.vline(cx - 1, sh + 1, 8, lo)
    for i in range(look.get('coat', 0)):                   # coat tails sway a little
        s.rect(cx - 1 - (i > 3 and near[0] < 0), hip + 1 + i, 7 + (i > 2), 1, top if i % 4 else lo)
    if look.get('pack'):
        s.rect(cx - 5, sh, 5, 9, look['pack']); s.vline(cx - 5, sh + 1, 7, shade(look['pack'], 0.7))
        s.hline(cx - 4, sh + 4, 4, shade(look['pack'], 1.4))
    if look.get('bumbag'):
        s.line(cx, sh, cx + 5, sh + 5, look['bumbag']); s.rect(cx + 3, sh + 4, 4, 3, look['bumbag'])

    # Head, looking right
    s.rect(cx + 1, y + 6, 3, 2, SKIN_LO)
    s.rect(cx + 1, y + 1, 5, 6, SKIN)
    s.set(cx + 6, y + 4, SKIN); s.set(cx + 4, y + 3, DARK)
    hair = look['hair']
    s.rect(cx, y, 5, 2, hair); s.rect(cx - 1, y + 1, 3, 5, hair); s.set(cx + 5, y + 1, hair)
    if look.get('long'):
        s.rect(cx - 2, y + 3, 3, 8, hair); s.vline(cx - 2, y + 4, 6, shade(hair, 1.4))
    if look.get('shades'):
        s.rect(cx + 3, y + 3, 3, 2, DARK); s.set(cx + 4, y + 3, '#71faff')
    if look.get('beard'):
        s.rect(cx + 2, y + 5, 4, 2, hair)
    if look.get('beanie'):
        s.rect(cx - 1, y - 1, 6, 3, look['beanie']); s.hline(cx - 1, y + 2, 7, shade(look['beanie'], 0.7))
    if look.get('cap'):
        s.rect(cx - 1, y - 1, 6, 3, look['cap']); s.hline(cx + 4, y + 1, 4, shade(look['cap'], 0.7))
    if look.get('scarf'):
        col = look['scarf']
        s.rect(cx - 1, y - 1, 5, 7, col); s.rect(cx, y + 6, 5, 2, col); s.vline(cx - 1, y, 5, shade(col, 0.7))
        s.set(cx + 4, y, hair)
    if look.get('phones'):
        s.rect(cx + 1, y + 2, 2, 3, look['phones']); s.hline(cx, y - 1, 4, look['phones'])

    # Near arm: holding something up, or swinging against the near leg
    ax = cx + 1
    if look.get('busy'):                                   # the caller draws what the arms are doing
        pass
    elif umbrella:
        u = '#8f1c26' if look.get('cap') or look.get('phones') else '#1e3a36' if look.get('scarf') else '#34444f'
        s.vline(cx + 7, 5, sh - 1, '#a9a7a7')
        for r, half in enumerate((3, 6, 8, 9, 10, 10)):
            s.rect(cx + 7 - half, 4 + r, half * 2 + 1, 1, shade(u, 1.35) if r < 2 else u)
        for i in range(-10, 11, 5):                        # the ribs end in points
            s.set(cx + 7 + i, 10, u)
        s.vline(cx + 3, 6, 4, shade(u, 0.75)); s.vline(cx + 11, 6, 4, shade(u, 0.75))
        limb(s, ax, sh + 1, ax + 1, sh + 5, 2, hi)
        limb(s, ax + 1, sh + 5, cx + 5, sh + 3, 2, hi)
        s.rect(cx + 6, sh + 2, 2, 2, SKIN)
    elif look.get('phone') or look.get('bottle'):
        limb(s, ax, sh + 1, ax + 1, sh + 6, 2, hi)
        limb(s, ax + 1, sh + 6, cx + 6, sh + 4, 2, hi)
        s.rect(cx + 7, sh + 3, 2, 2, SKIN)
        if look.get('phone'):
            s.rect(cx + 9, sh, 1, 4, '#262525'); s.vline(cx + 8, sh, 3, '#71faff')
        else:
            s.rect(cx + 8, sh - 1, 2, 5, '#127a2a'); s.vline(cx + 8, sh - 3, 2, '#2fa84a'); s.set(cx + 8, sh + 1, '#dcd6c6')
    else:
        reach = 4 if look.get('lead') else -swing          # the lead keeps his hand forward
        limb(s, ax, sh + 1, ax + reach, sh + 9, 2, hi)
        s.rect(ax + reach, sh + 9, 2, 2, SKIN)
    if look.get('tote'):
        s.line(cx + 1, sh, cx - 1, sh + 8, look['tote'])
        s.rect(cx - 4, sh + 8, 7, 7, look['tote']); s.rect(cx - 2, sh + 10, 3, 3, '#c43a27')
    return s


def people():
    """Two rows for each of PEOPLE, dry and under an umbrella; 9 columns: a walk of 8 and standing still."""
    return sheet([person(p, f, u) for p in PEOPLE for u in (False, True) for f in range(9)], PW, PH, 9)


def dog():
    """A terrier: 4 frames of trotting, standing, sniffing the ground."""
    out = []
    for f in range(6):
        s = Sprite(20, 14, outline=False)
        col, lo, hi = '#a97b4f', '#6b4a2f', '#dcd6c6'
        gait = ((2, -2), (0, 0), (-2, 2), (0, 0))[f] if f < 4 else (0, 0)
        for x, g, k in ((5, gait[1], lo), (12, gait[0], lo), (4, gait[0], col), (11, gait[1], col)):
            s.line(x, 8, x + g, 13, k); s.line(x + 1, 8, x + 1 + g, 13, k)
        s.rect(3, 5, 11, 5, col); s.hline(4, 4, 9, col); s.hline(5, 9, 8, hi); s.rect(6, 4, 4, 3, lo)
        s.line(3, 5, 1, 2 if f % 2 else 3, col)            # wagging
        hy = 6 if f == 5 else 0
        s.rect(13, 2 + hy, 4, 5, col); s.rect(16, 4 + hy, 3, 2, hi); s.set(19, 4 + hy, DARK)
        s.rect(13, 1 + hy, 2, 3, lo); s.set(16, 3 + hy, DARK); s.vline(13, 5, 3, '#be2633')
        out.append(s)
    return sheet(out, 20, 14, 6)


def cyclists():
    """Two riders (a commuter; a courier with a cube on their back), 4 frames of pedalling each."""
    out = []
    for coat, helmet, box in (('#d2d631', '#dcd6c6', None), ('#262525', '#c46927', '#2fa84a')):
        for f in range(4):
            s = Sprite(40, 44, outline=False)
            b = Sprite(34, 26, outline=False)
            bike(b, 0, 0, '#71a0a8' if not box else '#be2633')
            s.blit(b, 3, 18)
            crank = (20, 36)
            px, py = ((3, 0), (0, 3), (-3, 0), (0, -3))[f]
            for sx, sy, k in ((-px, -py, 0.65), (px, py, 1.0)):
                foot = (crank[0] + sx, crank[1] + sy)
                knee = (22 + (sx > 0), 28 + (sy > 0) - (sy < 0))
                limb(s, 15, 23, knee[0], knee[1], 3, shade('#3a4358', k))
                limb(s, knee[0], knee[1], foot[0], foot[1], 2, shade('#3a4358', k))
                s.rect(foot[0], foot[1], 4, 2, shade('#807e7e', k))
            for i in range(11):                            # leaning over the handlebars
                s.rect(14 + i // 2, 23 - i, 6, 1, coat if i % 5 else shade(coat, 0.8))
            limb(s, 20, 14, 23, 19, 2, shade(coat, 1.2)); limb(s, 23, 19, 26, 21, 2, shade(coat, 1.2))
            s.rect(27, 21, 2, 2, SKIN)
            if box:
                s.rect(5, 9, 12, 12, box); s.rect(5, 9, 12, 2, shade(box, 1.3)); s.vline(5, 9, 12, shade(box, 0.7))
                s.rect(8, 14, 6, 2, '#f0ece0')
            s.rect(20, 7, 5, 5, SKIN); s.set(25, 9, SKIN); s.set(23, 8, DARK)
            s.rect(18, 4, 7, 3, helmet); s.rect(18, 7, 2, 2, helmet); s.hline(18, 6, 8, shade(helmet, 0.7))
            s.rect(29, 25, 2, 2, '#fff4b8'); s.rect(4, 28, 2, 2, '#ff4d5e')
            sx, sy = ((0, -4), (3, -3), (4, 0), (3, 3))[f]  # one bright spoke, so the wheels turn
            for wx in (9, 28):
                s.line(wx, 36, wx + sx, 36 + sy, '#dcd6c6')
            out.append(s)
    return sheet(out, 40, 44, 4)


# ---------------------------------------------------------------- traffic
def cars():
    """The tile kit's parked car with a driver and its lights on: blue, red, a taxi, and that taxi for
    driving left, its sign mirrored so it reads right when the game flips it; 2 frames each, the wheels."""
    out = []
    for col, taxi in (('#3a5a7a', 0), ('#7a2a2a', 0), ('#c9bf96', 1), ('#c9bf96', -1)):
        for f in range(2):
            d = Sprite(128, 48, outline=False)
            car_body(d, col)
            s = Sprite(128, 48, outline=False)
            for (x, y), v in d.p.items():                  # that one is parked facing left
                s.set(127 - x, y, v)
            s.ellipse(63, 18, 2.5, 3, SKIN_LO); s.rect(60, 21, 7, 3, '#34444f')
            s.rect(60, 14, 5, 2, '#262525')
            s.rect(118, 27, 5, 5, '#fff4b8'); s.rect(5, 27, 4, 5, '#ff4d5e')
            for wx in (27, 99):
                a, b = ((3, 0), (2, 2))[f]
                s.line(wx - a, 39 - b, wx + a, 39 + b, '#262525'); s.line(wx + b, 39 - a, wx - b, 39 + a, '#262525')
            if taxi:
                sign = Sprite(17, 7, outline=False)
                sign.rect(0, 0, 17, 7, '#ffd23c'); sign.text(1, 1, 'TAXI', '#121114')
                for (x, y), v in sign.p.items():
                    s.set(55 + (x if taxi > 0 else 16 - x), 4 + y, v)
            out.append(s)
    return sheet(out, 128, 48, 2)


# ---------------------------------------------------------------- animals
def pigeons():
    """Standing, pecking, two steps, and 3 frames of flying."""
    B, L, D, N, F = '#807e7e', '#b0bac8', '#4a4a52', '#2f6a5e', '#d26ba0'
    legend = {'b': B, 'l': L, 'd': D, 'n': N, 'e': '#e08a3c', 'f': F, 'k': '#dcd6c6'}
    stand = ['............', '.......nn...', '......nnek..', '......nn....', '...bbbbnn...', '.bbllbbbb...', 'ddbdlbbb....', '...bbbb.....', '....f.f.....', '....f.f.....']
    peck = ['............', '............', '............', '...bbb......', '..bllbbb....', 'dbbdlbbbn...', 'd..bbbbbnn..', '....f.f.nen.', '....f.f..k..', '............']
    step1 = stand[:8] + ['....ff......', '...f..f.....']
    step2 = [r[1:] + '.' if 0 < i < 4 else r for i, r in enumerate(stand[:8])] + ['....f.f.....', '.....ff.....']
    up = ['..ll........', '..lll.......', '..dllb......', '...dbbb.nn..', '...bbbbbnne.', '.ddbbbbbb...', 'dd..bbb.....', '............', '............', '............']
    mid = ['............', '............', '............', '........nn..', '.lllbbbbnne.', 'dddllbbbb...', 'dd..bbb.....', '............', '............', '............']
    down = ['............', '............', '............', '........nn..', '...bbbbbnne.', '.ddbllbbb...', 'dd.dllb.....', '...dll......', '....l.......', '............']
    out = []
    for rows in (stand, peck, step1, step2, up, mid, down):
        s = Sprite(12, 10, outline=False)
        s.grid(0, 0, rows, legend)
        out.append(s)
    return sheet(out, 12, 10, 7)


def rat():
    """Three frames of running."""
    out = []
    for f in range(3):
        s = Sprite(16, 7, outline=False)
        col = '#6b5a50'
        s.ellipse(8, 3.5, 4, 2.2, col); s.rect(11, 3, 3, 2, col); s.set(14, 4, '#d28c6b'); s.set(12, 3, DARK)
        s.set(11, 1, '#d28c6b'); s.hline(6, 2, 4, shade(col, 1.3))
        s.line(4, 4, 0, (3, 5, 4)[f], '#a8694e')
        for x in ((5, 11), (7, 9), (6, 10))[f]:
            s.set(x, 6, '#a8694e')
        out.append(s)
    return sheet(out, 16, 7, 3)


def cat():
    """The Späti cat's ginger cousin: sitting, sitting with its tail up, 4 frames of walking."""
    O, LO, HI = c('O1'), c('O2'), c('O3')
    out = []
    for f in range(6):
        s = Sprite(22, 16, outline=False)
        if f < 2:
            s.ellipse(9, 11, 4, 4.4, O); s.rect(11, 8, 3, 8, O); s.rect(12, 9, 2, 4, HI); s.rect(6, 14, 9, 2, O)
            for y in (8, 11):
                s.hline(5, y, 4, LO)
            if f == 0:
                s.line(5, 15, 1, 14, LO); s.line(5, 14, 1, 13, O)
            else:
                s.line(5, 14, 2, 12, O); s.line(2, 12, 2, 8, O); s.set(3, 7, LO)
            hx, hy = 10, 2
        else:
            g = ((2, -2), (0, 1), (-2, 2), (1, 0))[f - 2]
            for x, k, col in ((6, g[1], LO), (13, g[0], LO), (5, g[0], O), (14, g[1], O)):
                s.line(x, 11, x + k, 15, col); s.line(x + 1, 11, x + 1 + k, 15, col)
            s.rect(4, 7, 12, 5, O); s.hline(5, 12, 9, HI)
            for x in (6, 9, 12):
                s.vline(x, 7, 3, LO)
            s.line(4, 8, 1, 5, O); s.line(1, 5, 1 + f % 2, 1, O); s.set(1 + f % 2, 1, LO)
            hx, hy = 14, 4
        s.rect(hx, hy + 1, 7, 5, O); s.hline(hx + 1, hy + 6, 5, HI)
        s.rect(hx, hy - 1, 2, 2, O); s.rect(hx + 5, hy - 1, 2, 2, O)
        s.set(hx + 3, hy + 3, '#d2d631'); s.set(hx + 6, hy + 3, '#d2d631'); s.set(hx + 5, hy + 4, '#d26ba0')
        out.append(s)
    return sheet(out, 22, 16, 6)


# ---------------------------------------------------------------- behind the glass
WINDOW_W, WINDOW_H = 32, 48


def window_people():
    """Silhouettes for a lit window, only where it is glass: 7 frames of someone crossing the room, 2 of them dancing,
    and 2 of someone at the window with a cup."""
    lit = next(b for b in street_art.build().blocks if b.name == 'window_lit').sprite
    glass = {xy for xy, col in lit.p.items() if col.lower() in WARM}
    out = []

    def figure(x, arms, lean=0):
        s = Sprite(WINDOW_W, WINDOW_H, outline=False)
        col = '#4a2c1c'
        s.ellipse(x + lean, 17, 3.4, 4, col); s.rect(x - 1, 20, 3, 4, col)
        s.ellipse(x, 27, 6, 4, col); s.rect(x - 6, 27, 12, 20, col)
        for ax, ay in arms:
            limb(s, x + (4 if ax > 0 else -6), 26, x + ax, 26 + ay, 3, col)
        masked = Sprite(WINDOW_W, WINDOW_H, outline=False)
        masked.p = {xy: v for xy, v in s.p.items() if xy in glass}
        out.append(masked)

    for i in range(7):
        figure(-3 + i * 6, [], lean=1)
    figure(15, [(9, -10), (-9, 4)], lean=1)
    figure(17, [(9, 4), (-10, -10)], lean=-1)
    figure(12, [(6, 6)])
    figure(12, [(5, -5)])
    return sheet(out, WINDOW_W, WINDOW_H, 11)


SPIT_W, SPIT_H = 10, 28


def doener_spit():
    """The spit in the shop_doener block (paint_doener in street_shops.py) going round: 4 frames."""
    out = []
    for f in range(4):
        s = Sprite(SPIT_W, SPIT_H, outline=False)
        for i, (rw, y) in enumerate(((7, 0), (8, 4), (9, 9), (9, 14), (8, 19), (6, 23))):
            left = 5 - rw // 2
            s.rect(left, y, rw, 5, '#7a3f1d' if i % 2 else '#8f4a22')
            s.hline(left, y, rw, '#b46a38')
            for k in range(3):                             # crisp bits that travel across it
                x = (k * 4 + i * 3 + f) % 12
                if x < rw:
                    s.rect(left + x, y + 2 + k % 2, 1, 2, '#c98a4c' if k % 2 else '#5a2c14')
        out.append(s)
    return sheet(out, SPIT_W, SPIT_H, 4)


# ---------------------------------------------------------------- regulars on the plaza
# Sheets of frames 34 px tall, feet on the bottom row; which frame shows when is up to src/systems/street/regulars.ts
RH = 34


def place(s, figure, x, flip=False):
    """Puts a 32x44 person into a scene, its head around x + 16, optionally mirrored."""
    for (px, py), col in figure.p.items():
        s.set(x + (31 - px if flip else px), py - (PH - RH), col)


def arm(s, pts, col, flip_at=None):
    """A sleeve through shoulder, elbow and wrist, with the hand at the end; flip_at mirrors it around that x."""
    m = (lambda x: 2 * flip_at - x) if flip_at is not None else (lambda x: x)
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        limb(s, min(m(x0), m(x0 + 1)), y0, min(m(x1), m(x1 + 1)), y1, 2, col)
    x, y = pts[-1]
    s.rect(min(m(x), m(x + 1)), y, 2, 2, SKIN)


BUSKER = dict(hair='#1d1b1b', long=True, top='#8f1c26', pants='#2c3444', shoes='#6b4a2f', scarf=None, beard=True, busy=True)


def busker():
    """Four frames of strumming; an amp behind, the open case with some coins in front."""
    out = []
    for f in range(4):
        s = Sprite(56, RH, outline=False)
        s.rect(0, 21, 11, 13, '#262525'); s.rect(1, 25, 9, 8, '#3c3a3a'); s.hline(1, 23, 6, '#807e7e')
        s.set(9, 23, '#ff4d5e')
        for y in range(26, 33, 2):
            s.hline(2, y, 7, '#262525')
        s.line(11, 32, 22, 33, DARK)
        nod = 1 if f == 2 else 0
        body = person(dict(BUSKER), STAND)
        for (x, y), col in body.p.items():                 # only the head nods along
            s.set(x + 8, y - (PH - RH) + (nod if y < 21 else 0), col)
        s.ellipse(27, 20, 4.5, 3.6, '#c46927'); s.ellipse(31, 18.5, 3.2, 2.8, '#c46927'); s.ellipse(28, 19.5, 1.4, 1.4, '#362f20')
        s.line(32, 18, 41, 13, '#6b4a2f'); s.line(32, 17, 41, 12, '#8a6240'); s.rect(41, 10, 3, 3, '#4a321f')
        arm(s, [(25, 13), (32, 17), (37 + (f > 1), 14)], '#6b151d')
        arm(s, [(22, 13), (23, 18), (26 + (f % 2), 18 + (0, 2, 3, 1)[f])], '#b0343f')
        s.rect(42, 30, 14, 4, '#1d1b1b'); s.rect(43, 30, 12, 2, '#8f1c26')
        s.line(42, 30, 40, 24, '#262525'); s.line(43, 30, 41, 24, '#4a2a20')
        for x, y in ((45, 31), (48, 30), (50, 31), (53, 30)):
            s.set(x, y, '#ffd23c' if x % 2 else '#dcd6c6')
        out.append(s)
    return sheet(out, 56, RH, 4)


def seated(s, x, look, flip, pose):
    """Somebody on the bench (its seat is 8 px up). Poses: 0 bottle on the knee, 1 drinking, 2 bottle held out, 3 talking
    with a hand."""
    m = (lambda px, w=1: x - px - w) if flip else (lambda px, w=1: x + px)
    r = lambda px, y, w, h, col: s.rect(m(px, w), y, w, h, col)
    top, hi, pants = look['top'], shade(look['top'], 1.3), look['pants']
    r(0, 14, 6, 11, top); r(4, 15, 1, 8, hi)
    r(1, 23, 9, 3, pants); r(8, 24, 3, 8, pants); r(3, 26, 6, 1, shade(pants, 0.7)); r(8, 32, 5, 2, look['shoes'])
    back = 1 if pose == 1 else 0                           # head tipped back
    r(1 - back, 12, 3, 2, SKIN_LO); r(1 - back, 7, 5, 6, SKIN); r(6 - back, 9 - back, 1, 1, SKIN); r(4 - back, 9, 1, 1, DARK)
    r(0 - back, 6, 6, 2, look['hair']); r(-1 - back, 7, 3, 6, look['hair'])
    if look.get('hat'):
        r(-1 - back, 4, 7, 3, look['hat']); r(-1 - back, 7, 7, 1, shade(look['hat'], 0.7))
    elbow, hand = {0: ((4, 21), (8, 21)), 1: ((6, 17), (7, 12)), 2: ((6, 19), (11, 16)), 3: ((5, 20), (9, 15))}[pose]
    for (x0, y0), (x1, y1) in (((2, 16), elbow), (elbow, hand)):
        for d in (0, 1):
            s.line(m(x0 + d), y0, m(x1 + d), y1, hi)
    r(hand[0], hand[1], 2, 2, SKIN)
    if pose == 1:
        r(7, 10, 5, 2, '#127a2a'); r(6, 10, 1, 1, '#2fa84a')
    else:
        bx, by = (10, 25) if pose == 3 else (hand[0] + 1, hand[1] + 1)
        r(bx, by - 4, 2, 5, '#127a2a'); r(bx, by - 6, 1, 2, '#2fa84a')


def drinkers():
    """Two friends on the bench: 0 sitting, 1 the left one drinks, 2 the right one drinks, 3 the left one talks, 4 the
    right one talks, 5 cheers."""
    a = dict(top='#4d6350', pants='#262525', shoes='#dcd6c6', hair='#c6c754')
    b = dict(top='#763190', pants='#3a4358', shoes='#be2633', hair='#1d1b1b', hat='#1e3a36')
    out = []
    for left, right in ((0, 0), (1, 0), (0, 1), (3, 0), (0, 3), (2, 2)):
        s = Sprite(40, RH, outline=False)
        seated(s, 5, a, False, left)
        seated(s, 35, b, True, right)
        out.append(s)
    return sheet(out, 40, RH, 6)


def firefolk():
    """Two people warming their hands, with room between them for the burning bin: 4 frames of shuffling and rubbing."""
    a = dict(hair='#807e7e', beanie='#2f5550', top='#5b5340', coat=5, pants='#262525', shoes='#3c3a3a', beard=True, busy=True)
    b = dict(hair='#9f402d', long=True, top='#2f5550', coat=3, pants='#4a321f', shoes='#121114', busy=True)
    out = []
    for f in range(4):
        s = Sprite(64, RH, outline=False)
        place(s, person(a, STAND), 0)
        place(s, person(b, STAND), 32, flip=True)
        rub = (0, 1, 0, -1)[f]
        arm(s, [(15, 13), (17, 19), (21 + rub, 17)], shade(a['top'], 1.3))
        arm(s, [(17, 13), (19, 17), (22 - rub, 15)], a['top'])
        arm(s, [(15, 13), (17, 18), (21 - (f == 2), 16 + (f == 2))], shade(b['top'], 1.3), flip_at=31)
        out.append(s)
    return sheet(out, 64, RH, 4)


def pingpong():
    """Two players either side of the table (pingpong_table in the street kit, 48 px wide, drawn separately): 8 frames,
    the ball there and back."""
    a = dict(hair='#6b4a2f', top='#c43a27', pants='#8a7a5a', shoes='#f0ece0', busy=True)
    b = dict(hair='#121114', cap='#d2d631', top='#3c3a3a', pants='#2c3444', shoes='#c46927', busy=True)
    ball = [(33, 16), (43, 11), (55, 19), (67, 13), (78, 16), (68, 11), (56, 19), (44, 13)]
    out = []
    for f in range(8):
        s = Sprite(112, RH, outline=False)
        for look, flip, hit in ((a, False, 0), (b, True, 4)):
            near = min((f - hit) % 8, (hit - f) % 8)       # frames from this player's stroke
            lean = 2 if near == 0 else 1 if near == 1 else 0
            x = 79 - lean if flip else 1 + lean
            place(s, person(look, STAND), x, flip)
            at = 55.5 if flip else None
            sx = 16 + lean
            hand = [(28, 17), (25, 19), (22, 21), (21, 21), (20, 21)][near]
            arm(s, [(sx, 13), (sx + 2, 18), hand], shade(look['top'], 1.3), flip_at=None if at is None else 55)
            px = hand[0] + 2
            s.rect(111 - px - 4 if flip else px, hand[1] - 2, 4, 4, '#be2633'); s.set(111 - px if flip else px, hand[1] + 2, '#6b4a2f')
        s.rect(ball[f][0], ball[f][1], 2, 2, '#f0ece0')
        out.append(s)
    return sheet(out, 112, RH, 4)


def bottle():
    """An empty somebody left on the pavement: 2 frames, plain and catching the light."""
    out = []
    for f in range(2):
        s = Sprite(6, 11, outline=False)
        s.rect(2, 0, 2, 4, '#4a7a3a'); s.hline(2, 0, 2, '#c6c754')
        s.rect(1, 4, 4, 7, '#3a6b32'); s.vline(4, 4, 7, '#274a24'); s.vline(1, 4, 7, '#6aa04e')
        s.rect(1, 6, 4, 3, '#f0ece0'); s.hline(2, 7, 2, '#d93532')
        if f:
            s.rect(1, 1, 3, 1, '#ffffff'); s.vline(2, 0, 4, '#ffffff'); s.set(1, 4, '#ffffff'); s.set(1, 5, '#ffffff')
        out.append(s)
    return sheet(out, 6, 11, 2)
