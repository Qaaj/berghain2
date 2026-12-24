"""The two people who decide your night, as conversation close-ups (192x120 native, like npc_art.py's), and what the
story puts in your pockets.

    bouncer_talk   at the Berghain's steel door, under its one lamp        public/assets/talk/bouncer.png
    dj_talk        behind the decks of the record shop                     public/assets/talk/dj.png
    ticket, dubplate   HUD icons                                           public/assets/pickups/pickup_*.png

Run by the `npc` pipeline. Neither has a street sprite: the bouncer is part of the Berghain block (fhain_art.py), the
DJ is a prop in his shop (dj_art.py), and these match how they look there.
"""
from npc_art import SKIN, SKIN_HI, SKIN_LO, TALK_H, TALK_W, frame, outlined
from spriteart import Sprite, mix, noise, shade

SKIN_DK = '#7d4a37'
SKIN_BLACK = '#121114'


def oval(s, cx, cy, rx, ry, colour):
    """Fills an ellipse, colour(u, v) per pixel with u, v in -1..1; None leaves a hole."""
    for y in range(int(cy - ry), int(cy + ry) + 2):
        for x in range(int(cx - rx), int(cx + rx) + 2):
            u, v = (x - cx) / rx, (y - cy) / ry
            if u * u + v * v <= 1:
                col = colour(u, v)
                if col:
                    s.set(x, y, col)


def face(s, fx, fy, rx, ry, lamp):
    """A head seen from the front; lamp(u, v) says how much light arrives (-1..1)."""
    def col(u, v):
        if v > 0.4 and (u * (1 + (v - 0.4) * 0.8)) ** 2 + v * v > 1:
            return None                                    # the jaw narrows
        k = lamp(u, v)
        return SKIN_HI if k > 0.45 else SKIN if k > -0.1 else SKIN_LO if k > -0.65 else SKIN_DK
    oval(s, fx, fy, rx, ry, col)


# ---------------------------------------------------------------- the bouncer
def bouncer_talk():
    s = Sprite(TALK_W, TALK_H, outline=False)
    rng = noise(66)
    lx, ly = 58, 4                                         # the bare lamp over the door

    def light(x, y):
        return max(0.0, 1 - (((x - lx) * 0.8) ** 2 + (y - ly) ** 2) ** 0.5 / 130)

    for y in range(TALK_H):                                # concrete, stained, falling off into the dark
        for x in range(TALK_W):
            k = light(x, y)
            col = '#5d5444' if rng.random() > 0.1 else '#4d4538'
            s.set(x, y, mix(shade(col, 0.35 + 0.9 * k), '#fff0c8', 0.18 * k * k))
    x0, x1 = 12, 104                                       # the steel double door
    s.rect(x0 - 5, 12, x1 - x0 + 10, TALK_H, '#121114')
    for y in range(16, TALK_H):
        for x in range(x0, x1):
            k = light(x, y)
            px = (x - x0) % 46
            col = '#3f4247' if px not in (0, 45) else '#121114'
            if px in (4, 41) and y > 20:
                col = '#2c2e33'
            elif px == 5 and y > 20:
                col = '#5b5f66'
            s.set(x, y, shade(col, 0.45 + 1.0 * k))
    s.rect(52, 66, 3, 16, '#807e7e'); s.vline(52, 66, 16, '#a9a7a7')
    s.rect(61, 66, 3, 16, '#807e7e'); s.vline(61, 66, 16, '#a9a7a7')
    s.rect(48, 5, 22, 5, '#262525'); s.rect(51, 9, 16, 3, '#fff0c8'); s.hline(51, 11, 16, '#ffffff')   # lamp
    for x, y, col in ((166, 26, '#f0ece0'), (174, 34, '#be2633'), (163, 88, '#d2d631'), (180, 70, '#71faff')):
        s.rect(x, y, 7, 5, shade(col, 0.6)); s.hline(x + 1, y + 2, 5, shade(col, 0.35))                # stickers
    for x in range(150, 188, 3):                           # the bass, as light under the shutter further along
        s.rect(x, 114, 2, 2, '#5a2a78' if (x // 3) % 3 else '#8a3fb0')

    # him: wide, black bomber jacket, arms folded
    cx = 122
    for y in range(70, TALK_H):
        half = min(62, 26 + (y - 70) * 3.0)
        for x in range(int(cx - half), int(cx + half) + 1):
            u = (x - cx) / half
            col = '#2a2a2e' if u < -0.3 else '#1f1f23' if u < 0.45 else '#161619'
            if u < -0.9 or y - 70 < 2 and u < 0.2:
                col = '#4a4a50'                            # the lamp along his shoulder
            s.set(x, y, col)
    oval(s, cx, 72, 21, 9, lambda u, v: '#262629' if v > -0.2 else '#38383d')                          # collar
    for x in range(cx - 20, cx + 21, 3):
        s.vline(x, 70, 6, '#1a1a1d')
    s.vline(cx, 80, 16, '#a9a7a7'); s.rect(cx - 1, 80, 3, 3, '#dcd6c6')                                 # zip
    for x0_, y0_, w, up in ((cx - 48, 101, 74, False), (cx - 22, 96, 72, True)):                       # folded arms
        for i in range(w):
            y = y0_ + (-(i // 9) if up else i // 14)
            s.rect(x0_ + i, y, 1, 13, '#26262a'); s.set(x0_ + i, y, '#4a4a50' if i < w * 0.6 else '#333338')
            s.set(x0_ + i, y + 12, '#101012')
    oval(s, cx + 34, 94, 8, 6, lambda u, v: SKIN if v < 0 else SKIN_LO)                                 # a hand
    for i in range(4):
        s.vline(cx + 30 + i * 3, 92, 6, SKIN_DK)
    s.rect(cx + 28, 100, 10, 2, '#a9a7a7')                 # a ring of keys' worth of steel at the cuff

    fx, fy = cx - 3, 42
    s.rect(fx - 13, fy + 16, 28, 16, SKIN_LO); s.rect(fx + 2, fy + 16, 13, 16, SKIN_DK)                 # neck
    face(s, fx, fy, 20, 27, lambda u, v: -0.85 * u - 0.45 * v)
    oval(s, fx - 6, fy - 17, 7, 4, lambda u, v: '#f0c8a8' if u * u + v * v < 0.5 else SKIN_HI)          # shaved head shines
    for y in range(fy - 26, fy - 8):                       # the shadow of what hair is left
        for x in range(fx - 20, fx + 21):
            if s.p.get((x, y)) in (SKIN, SKIN_LO, SKIN_DK) and (x > fx + 8 or x < fx - 17) and rng.random() < 0.4:
                s.set(x, y, shade(s.p[(x, y)], 0.8))
    for side, col in ((-1, SKIN), (1, SKIN_DK)):           # ears, one with rings
        oval(s, fx + side * 21, fy + 1, 3, 6, lambda u, v, c=col: c)
    for i in range(3):
        s.set(fx - 23, fy + 2 + i * 2, '#f0ece0')
    s.rect(fx - 19, fy - 6, 38, 2, SKIN_BLACK)             # sunglasses, with the lamp and you in them
    for x in (fx - 17, fx + 2):
        s.rect(x, fy - 5, 15, 9, SKIN_BLACK); s.hline(x + 1, fy + 4, 13, SKIN_BLACK)
        s.rect(x + 2, fy - 3, 11, 5, '#262a33'); s.hline(x + 2, fy - 3, 11, '#3b4250')
        s.rect(x + 3, fy - 3, 3, 1, '#fff0c8'); s.vline(x + 8, fy - 1, 3, '#d26ba0')
    for y in range(fy + 1, fy + 11):                       # nose
        s.set(fx - 1, y, SKIN_HI); s.set(fx, y, SKIN); s.set(fx + 1, y, SKIN_LO)
    s.hline(fx - 4, fy + 11, 8, SKIN_DK); s.set(fx - 5, fy + 10, SKIN_LO)
    s.rect(fx - 1, fy + 12, 2, 2, '#dcd6c6')               # septum ring
    for y in range(fy + 9, fy + 29):                       # a full grey beard, cut square
        for x in range(fx - 19, fx + 20):
            inside = ((x - fx) / 20) ** 2 + ((y - fy) / 29) ** 2 <= 1
            if inside and (y > fy + 13 or abs(x - fx) > 11):
                r = rng.random()
                base = '#5b5a5a' if x < fx - 2 else '#47433c'
                s.set(x, y, '#807e7e' if r < 0.16 and x < fx + 4 else shade(base, 0.75) if r > 0.75 else base)
    s.hline(fx - 7, fy + 17, 14, '#6b3a30'); s.hline(fx - 6, fy + 18, 12, '#2f2a28')                    # mouth: a line
    s.line(fx + 14, fy - 20, fx + 18, fy - 8, '#3460d9'); s.line(fx + 17, fy - 17, fx + 13, fy - 11, '#3460d9')   # tattoo
    frame(s)
    return s


# ---------------------------------------------------------------- the DJ
def dj_talk():
    s = Sprite(TALK_W, TALK_H, outline=False)
    rng = noise(11)
    for y in range(TALK_H):                                # the shop: purple dark, pink from the neon on the left
        for x in range(TALK_W):
            k = max(0.0, 1 - ((x - 34) ** 2 + (y - 22) ** 2) ** 0.5 / 130)
            s.set(x, y, mix('#1c1526', '#7a2f78', 0.75 * k))
    sleeves = ['#be2633', '#d2d631', '#71faff', '#dcd6c6', '#2fa84a', '#e08a3c', '#3460d9', '#d26ba0', '#262525']
    for row, y in enumerate((38, 66)):                     # record sleeves on the wall
        for i in range(9):
            x = 8 + i * 21
            col = sleeves[(i * 5 + row * 4) % len(sleeves)]
            col = shade(mix(col, '#5a2a78', 0.35), 0.75)
            s.rect(x, y, 18, 18, col); s.hline(x, y, 18, shade(col, 1.4)); s.rect(x, y + 18, 18, 2, '#120d18')
            kind = (i + row) % 4
            if kind == 0:
                oval(s, x + 9, y + 9, 6, 6, lambda u, v: '#121114' if u * u + v * v > 0.12 else '#f0ece0')
            elif kind == 1:
                s.rect(x + 3, y + 4, 12, 2, shade(col, 0.5)); s.rect(x + 3, y + 8, 8, 2, shade(col, 0.5))
            elif kind == 2:
                s.line(x + 2, y + 15, x + 15, y + 2, shade(col, 1.6)); s.line(x + 5, y + 15, x + 15, y + 5, shade(col, 1.6))
    for dx, dy, col in ((1, 1, '#5a1f55'), (0, 0, '#ff71f0')):
        s.text(12 + dx, 13 + dy, 'VINYL', col, 3)
    s.text(12, 13, 'VINYL', '#ffb8f6', 3); s.text(12, 14, 'VINYL', '#ff71f0', 3)

    cx = 112                                               # him: black tee with the pink print, headphones round the neck
    for y in range(74, TALK_H):
        half = min(48, 18 + (y - 74) * 2.6)
        for x in range(int(cx - half), int(cx + half) + 1):
            u = (x - cx) / half
            s.set(x, y, '#7a3a72' if u < -0.9 else '#2e2a31' if u < 0 else '#242126')
    oval(s, cx, 104, 11, 11, lambda u, v: '#ff71f0' if 0.6 < u * u + v * v or u * u + v * v < 0.18 else None)
    fx, fy = cx - 2, 46
    s.rect(fx - 9, fy + 16, 19, 16, SKIN_LO); s.rect(fx + 2, fy + 16, 8, 16, SKIN_DK)
    face(s, fx, fy, 17, 24, lambda u, v: -0.8 * u - 0.2 * v)
    for y in range(fy - 10, fy + 8):                       # neon on the edge of his cheek
        s.set(fx - 16 - (1 if abs(y - fy) < 6 else 0), y, '#ff9df5')
    for y in range(fy + 8, fy + 24):                       # stubble
        for x in range(fx - 14, fx + 15):
            if s.p.get((x, y)) in (SKIN, SKIN_LO, SKIN_HI) and rng.random() < 0.3:
                s.set(x, y, shade(s.p[(x, y)], 0.74))
    oval(s, fx, fy - 17, 20, 15, lambda u, v: None if v > 0.62 else '#4d464f' if u < -0.7 else '#302c33' if (int(u * 20) % 3) else '#262329')   # beanie
    s.rect(fx - 19, fy - 13, 38, 6, '#3b363e'); s.hline(fx - 19, fy - 13, 38, '#5a525c'); s.hline(fx - 19, fy - 8, 38, '#1c1a1e')
    for x in range(fx - 18, fx + 19, 3):
        s.vline(x, fy - 12, 4, '#2a262d')
    ey = fy
    for ex in (fx - 12, fx + 3):                           # half-shut eyes: it's early, it's always early
        s.hline(ex, ey - 4, 9, '#3a2a22')
        s.rect(ex + 1, ey - 1, 7, 2, SKIN_LO); s.hline(ex + 1, ey + 1, 7, SKIN_BLACK)
        s.hline(ex + 2, ey + 2, 5, '#dcd6c6'); s.rect(ex + 3, ey + 1, 3, 2, '#3a2a22')
        s.hline(ex + 1, ey + 4, 7, SKIN_DK)
    for y in range(ey + 1, ey + 10):
        s.set(fx - 1, y, SKIN_HI); s.set(fx, y, SKIN_LO)
    s.hline(fx - 4, ey + 10, 7, SKIN_DK)
    s.hline(fx - 6, ey + 15, 11, '#6b3a30'); s.set(fx + 5, ey + 14, '#6b3a30'); s.set(fx + 6, ey + 13, '#6b3a30')   # a smirk
    s.hline(fx - 4, ey + 17, 7, SKIN_LO)
    oval(s, cx - 1, 77, 24, 9, lambda u, v: ('#5b5a5a' if v < 0 else '#3c3a3a') if u * u + v * v > 0.66 and v > -0.5 else None)   # headphones
    for side in (-1, 1):
        x = cx - 1 + side * 21
        oval(s, x, 76, 8, 10, lambda u, v: '#262525' if u * u + v * v > 0.45 else '#71faff' if u * u + v * v > 0.28 else '#3c3a3a')

    s.rect(4, 104, 184, 16, '#1c1a1f'); s.hline(4, 104, 184, '#5b5a5a'); s.hline(4, 106, 184, '#ff71f0')              # the booth
    for tx in (36, 156):                                   # two turntables, seen from the front
        oval(s, tx, 103, 27, 7, lambda u, v: '#807e7e' if u * u + v * v > 0.86 else '#0c0b0d' if (u * u + v * v) * 9 % 2 > 0.5 else '#262329')
        oval(s, tx, 103, 7, 2, lambda u, v, c=('#d2d631' if tx < 100 else '#f0ece0'): c)
        s.line(tx + 30, 96, tx + 12, 102, '#dcd6c6'); s.rect(tx + 28, 94, 5, 4, '#a9a7a7')
    for i in range(6):                                     # mixer lights
        s.rect(82 + i * 5, 110, 3, 3, ('#2fa84a', '#2fa84a', '#d2d631', '#d2d631', '#e08a3c', '#d93532')[i])
        s.vline(83 + i * 5, 114, 4, '#807e7e')
    frame(s)
    return s


# ---------------------------------------------------------------- pockets
def ticket():
    """A BVG paper ticket, stamped."""
    s = Sprite(14, 9, outline=False)
    s.rect(0, 0, 14, 9, '#f0ece0'); s.rect(0, 0, 14, 3, '#d2d631'); s.vline(10, 0, 9, '#b3ac99')
    s.hline(2, 1, 5, '#262525'); s.hline(2, 4, 6, '#807e7e'); s.hline(2, 6, 4, '#807e7e')
    s.rect(11, 4, 2, 3, '#d93532')
    return outlined(s)


def dubplate():
    """A ten-inch with a handwritten label, a little singed along one edge."""
    s = Sprite(17, 17, outline=False)
    oval(s, 8, 8, 8.4, 8.4, lambda u, v: '#1a1a1d' if int((u * u + v * v) ** 0.5 * 8) % 2 else '#33333a')
    oval(s, 8, 8, 3.2, 3.2, lambda u, v: '#f0ece0')
    s.hline(6, 7, 5, '#d93532'); s.set(8, 8, '#121114'); s.hline(6, 10, 3, '#807e7e')
    s.line(3, 4, 5, 2, '#a9a7a7'); s.line(12, 13, 13, 12, '#807e7e')
    for x, y in ((14, 3), (15, 4), (15, 5), (13, 2)):
        s.set(x, y, '#c46927')
    return outlined(s)
