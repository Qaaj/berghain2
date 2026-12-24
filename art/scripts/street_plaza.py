"""The plaza in the Neukölln street kit: the bear on the firewall, string lights, a concrete ping-pong table, and the
markers for the people who hang out there (their sprites are in street_life_art.py)."""
import math

from spriteart import shade
from street_props import marker_tile

BULB = '#ffe08a'
MARKERS = [('marker_busker', 'B', '#71a0a8'), ('marker_drinkers', 'D', '#8fd18a'),
           ('marker_pingpong', 'P', '#71faff'), ('marker_firefolk', 'F', '#e08a3c')]
BOTTLE = ('marker_bottle', 'E', '#6aa04e')                 # an empty: somewhere people leave their bottles (both streets)


def bear(s):
    """The Berlin bear as a DJ, 128x96, painted over the whole end wall of a house."""
    for y in range(96):                                    # sunset behind it, in flat bands of wall paint
        s.hline(0, y, 128, ('#2a1f4a', '#4a2a68', '#8a3a78', '#c9566e', '#e08a3c')[min(4, y // 20)])
    s.ellipse(64, 50, 45, 45, '#ffd23c')
    s.ellipse(64, 50, 41, 41, '#f0b040')
    fur, lo, hi = '#4a321f', '#2e2016', '#6b4a2f'
    for side in (-1, 1):
        s.ellipse(64 + side * 24, 22, 10, 10, fur); s.ellipse(64 + side * 24, 23, 5.5, 5.5, '#a97b4f')
    s.ellipse(64, 104, 46, 28, '#134ae0')                  # tracksuit
    s.ellipse(64, 104, 42, 25, '#3460d9')
    for side in (-1, 1):
        for i in range(3):
            s.line(64 + side * (30 + i * 4), 84 + i * 2, 64 + side * (34 + i * 4), 95, '#f0ece0')
    s.vline(64, 80, 16, '#f0ece0')
    s.ellipse(64, 45, 30, 29, fur)
    s.ellipse(56, 34, 18, 13, hi); s.ellipse(58, 38, 18, 13, fur)
    s.ellipse(64, 74, 20, 6, lo); s.ellipse(64, 71, 21, 6, fur)
    s.ellipse(64, 59, 14, 11, '#a97b4f'); s.ellipse(64, 53, 6, 4, '#121114'); s.hline(61, 51, 4, '#807e7e')
    s.vline(64, 57, 6, '#121114'); s.line(64, 63, 57, 65, '#121114'); s.line(64, 63, 71, 65, '#121114')
    s.rect(61, 65, 3, 3, '#ffd23c')                        # a gold tooth
    for x in (41, 66):                                     # sunglasses with the skyline in them
        s.rect(x, 36, 21, 12, '#121114'); s.rect(x + 1, 48, 19, 1, '#121114')
        s.rect(x + 2, 38, 17, 8, '#71faff'); s.rect(x + 2, 43, 17, 3, '#d26ba0')
        for i, h in enumerate((2, 4, 3, 6, 2, 3)):
            s.rect(x + 3 + i * 3, 46 - h, 2, h, '#2a1f4a')
    s.rect(61, 38, 6, 3, '#121114')
    for i in range(-30, 31):                               # headphones over the top of the head
        y = 14 + round(i * i / 62)
        s.rect(64 + i, y, 1, 4, '#d93532' if i % 12 else '#8f1c26')
    for x in (29, 90):
        s.rect(x, 30, 10, 24, '#d93532'); s.rect(x + 2, 32, 6, 20, '#8f1c26'); s.vline(x, 31, 22, '#ff6a5e')
    s.text(3, 5, 'KIEZ', '#ff71f0', 2); s.text(3, 18, 'BLEIBT', '#ffffff'); s.text(105, 5, 'NK 44', '#ffffff')
    for (x, y), col in list(s.p.items()):                  # weathered: some of the paint has come off the plaster
        if (x * 37 + y * 101 + x * y) % 47 == 0:
            s.p[(x, y)] = shade(col, 0.72)


def lights(s):
    """One sagging span of bulbs, 5 tiles; spans join end to end."""
    for x in range(80):
        y = 2 + round(9 * (1 - ((x - 39.5) / 39.5) ** 2))
        s.set(x, y, '#121114')
        if x % 10 == 5:
            s.vline(x, y + 1, 1, '#3c3a3a')
            s.rect(x - 1, y + 2, 2, 2, BULB); s.set(x - 1, y + 2, '#fff4b8')
    s.rect(0, 0, 1, 4, '#5b5a5a'); s.rect(79, 0, 1, 4, '#5b5a5a')


def table(s):
    """Concrete, with a steel net, like in every Berlin park."""
    s.rect(1, 3, 46, 3, '#8a847b'); s.hline(1, 3, 46, '#b3ac99'); s.hline(1, 5, 46, '#5f5b55')
    for x in (8, 34):
        s.rect(x, 6, 6, 10, '#6b6762'); s.vline(x, 6, 10, '#8a847b'); s.vline(x + 5, 6, 10, '#47433c')
    s.rect(23, 0, 2, 4, '#a9a7a7'); s.rect(35, 8, 3, 3, '#ff71f0'); s.rect(10, 9, 2, 2, '#71faff')


def normaluhr(s):
    """The city's standard street clock, 32x96. The hands are drawn by the game (src/systems/clock.ts), which knows
    the time; they turn round pixel (15, 15)."""
    s.rect(14, 26, 3, 70, '#3c3a3a'); s.vline(14, 26, 70, '#807e7e')
    s.rect(13, 87, 5, 3, '#3c3a3a'); s.rect(12, 90, 7, 6, '#262525'); s.hline(12, 90, 7, '#5b5a5a')
    for r, col in ((12, '#121114'), (11, '#3c3a3a'), (10, '#fff4d0')):
        s.ellipse(15, 15, r + 0.3, r + 0.3, col)
    for i in range(12):
        a = i * math.pi / 6
        s.set(15 + round(math.sin(a) * 8.6), 15 - round(math.cos(a) * 8.6), '#807e7e' if i % 3 else '#121114')


def street_clock(sheet):
    sheet.group('street clock')
    normaluhr(sheet.add('normaluhr', 2, 6))


def plaza(sheet):
    sheet.group('plaza')
    bear(sheet.add('mural_bear', 8, 6))
    lights(sheet.add('lights', 5, 1))
    table(sheet.add('pingpong_table', 3, 1))
    sheet.group('markers')
    for name, letter, col in MARKERS + [BOTTLE]:
        marker_tile(sheet.add(name), letter, col)
