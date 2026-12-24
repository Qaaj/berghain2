"""Builds the starter Neukölln street (public/assets/tilemaps/street.json) from the tile kit (street pipeline).

It is only a starting point: open art/tilesets/neukoelln_street.png in the Sprite Fusion tilemap editor,
build your own street with the layer names below, export, and `npm run import-map -- street map.zip` to A/B it.

Layers, bottom to top:  far (scrolls at half speed) | buildings | details | yard (things on the empty lot) |
                        ground (collider) | props (incl. the chain-link fence) |
                        markers (hidden, spawns things) | front (drawn over the player, e.g. trees, bins)
Marker tiles (see the 'markers' section of the tileset): P player start, D door into the Späti,
R door into the record shop, U U-Bahn entrance, S/W/C smoker/weirdo/cop, X dealer, J Jule, F fire bin, K cat,
B/D/P/F (last row of the sheet) the busker, drinkers, ping-pong players and people round the fire on the plaza. An entity stands on the bottom of its marker tile.
"""
import random

from tilemaplib import Level

W, H = 177, 15
GROUND = 13          # the row the player walks on top of
PAL = 'abcde'
PLAZA, PLAZA_END = 58, 86     # the open middle of the street, one screen wide
CROSSING = 87        # the zebra crossing next to it, 4 tiles


def build():
    L = Level('neukoelln_street', W, H)
    rng = random.Random(1)
    for name, collider in (('far', False), ('buildings', False), ('details', False), ('yard', False), ('ground', True),
                           ('props', False), ('markers', False), ('front', False)):
        L.layer(name, collider)

    # ---------------------------------------------------------------- ground
    for x in range(W):
        top = 'cobble_top_' + 'ab'[x % 2] if PLAZA <= x < PLAZA_END else 'pave_top_' + 'abc'[(x * 7 + x // 3) % 3]
        L.set('ground', x, GROUND, L.catalog['blocks'][top]['id'])
        L.set('ground', x, GROUND + 1, L.catalog['blocks']['curb_' + 'ab'[x % 2]]['id'])
    for x in range(CROSSING, CROSSING + 4):
        L.put('ground', 'crosswalk_top', x, GROUND)
        L.put('ground', 'asphalt_fill', x, GROUND + 1)
    L.put('ground', 'manhole_top', 27, GROUND)
    L.put('ground', 'grate_top', 46, GROUND)
    L.put('ground', 'manhole_top', 134, GROUND)
    L.put('ground', 'bikelane_top', 104, GROUND)
    for x in (12, 35, 74, 94, 121, 152):
        L.put('props', 'puddle', x, GROUND - 1)
    for x in (6, 24, 64, 79, 100, 129, 150):
        L.put('props', 'litter_a' if x % 2 else 'litter_b', x, GROUND - 1)
    for x in (61, 85, 123):
        L.put('props', 'leaves', x, GROUND - 1)

    def window_style():
        return rng.choice(['dark', 'dark', 'dark', 'lit', 'lit', 'curtain', 'curtain', 'shutter', 'plants', 'tv'])

    def plaster(x0, w, top, pal, plinth_rows=(9, 12)):
        """Wall from `top` to the street, with a band above the ground floor and a plinth at the bottom."""
        for y in range(top, GROUND):
            for x in range(x0, x0 + w):
                kind = 'dirty' if rng.random() < 0.18 else 'damaged' if rng.random() < 0.04 else 'plain'
                L.put('buildings', 'wall_%s_%s' % (kind, pal), x, y)
            if y == 8:
                for x in range(x0, x0 + w):
                    L.put('buildings', 'wall_band_' + pal, x, y)
            if y == 12:
                for x in range(x0, x0 + w):
                    L.put('buildings', 'wall_plinth_' + pal, x, y)

    def upper(x0, w, floors, pal, balcony=True, windows=(1, 4, 7)):
        tops = (4, 0)[:floors]
        for i, r in enumerate(tops):
            for wx in windows:
                if wx + 1 < w:
                    L.put('buildings', 'window_' + window_style(), x0 + wx, r + 1)
            if balcony and i == 0:
                L.put('details', 'balcony_' + rng.choice(['plain', 'plants', 'dish', 'laundry']), x0 + 3, r + 2)

    def roofline(x0, w, pal):
        for x in range(x0, x0 + w):
            L.put('buildings', 'cornice_' + pal, x, 2)
            L.put('buildings', 'roof_slate', x, 1)
            L.put('buildings', 'roof_slate', x, 0)
        L.put('buildings', 'chimney', x0 + 2, -1)
        L.put('details', 'aerial', x0 + w - 3, 0)

    def shop_building(x0, shop, pal, floors=2, door_marker=None, w=10, windows=(1, 4, 7)):
        plaster(x0, w, 4 if floors == 1 else 0, pal)
        L.put('buildings', shop, x0 + 2, 9)
        for x in (x0, x0 + 1, x0 + w - 2, x0 + w - 1):
            L.put('buildings', 'wall_plain_' + pal, x, 9)
        if floors == 1:
            roofline(x0, w, pal)
        upper(x0, w, floors, pal, balcony=floors > 1, windows=windows)
        if door_marker:
            L.put('markers', door_marker, x0 + 2 + 4, 12)

    def apartment_building(x0, door, pal, w=10, windows=(1, 4, 7)):
        plaster(x0, w, 0, pal)
        L.put('buildings', door, x0 + 3, 9)
        L.put('buildings', 'window_dark', x0, 9)
        L.put('buildings', 'window_lit', x0 + 7, 9)
        if w >= 12:
            L.put('buildings', 'window_curtain', x0 + 10, 9)
        upper(x0, w, 2, pal, windows=windows)

    def pavilion(x0, shop, pal, w=8):
        """A single-storey shop with a flat roof: open sky above it."""
        for x in range(x0, x0 + w):
            L.put('buildings', 'cornice_' + pal, x, 7)
            for y in range(9, GROUND):
                L.put('buildings', 'wall_%s_%s' % ('plinth' if y == 12 else 'plain', pal), x, y)
        L.put('buildings', shop, x0 + 1, 9)
        L.put('details', 'aerial', x0 + w - 2, 5)
        L.put('details', 'sat_dish', x0 + 1, 6)

    def firewall(x0, w, top, pal):
        """The blind end wall of a house set back from the street, there to be painted."""
        for x in range(x0, x0 + w):
            L.put('buildings', 'cornice_' + pal, x, top)
            for y in range(top + 2, GROUND):
                kind = 'plinth' if y == 12 else 'dirty' if rng.random() < 0.2 else 'damaged' if rng.random() < 0.06 else 'plain'
                L.put('buildings', 'wall_%s_%s' % (kind, pal), x, y)

    def passage_building(x0, pal, w=8):
        plaster(x0, w, 0, pal)
        L.put('buildings', 'passage', x0 + 2, 9)
        upper(x0, w, 2, pal, balcony=False, windows=(1, 5))

    # ----------------------------------------------------------- buildings
    # Widths and heights vary on purpose: a low shop, a gap or the plaza every few houses, so the row never gets even
    shop_building(0, 'shop_kneipe', 'a', w=11, windows=(1, 4, 8))
    shop_building(11, 'shop_spati', 'd', floors=1, door_marker='marker_door', w=9, windows=(1, 5))
    apartment_building(20, 'door_apt_brown', 'c', w=12, windows=(1, 4, 7, 10))
    passage_building(32, 'e')
    pavilion(40, 'shop_handy', 'c')
    shop_building(48, 'shop_doener', 'b')
    firewall(62, 12, 1, 'e')                       # behind the plaza
    shop_building(91, 'shop_kiosk', 'c', floors=1)
    apartment_building(101, 'door_apt_green', 'a', w=12, windows=(1, 4, 7, 10))
    shop_building(113, 'shop_friseur', 'e', w=9)
    # 122-124: nobody ever built here
    shop_building(125, 'shop_closed', 'b')
    shop_building(135, 'shop_apotheke', 'a', floors=1, windows=(1, 4))
    shop_building(145, 'shop_dj', 'c', door_marker='marker_djdoor')

    # ---------------------------------------------------------- graffiti etc
    L.put('details', 'tag_rave', 8, 10)
    L.put('details', 'mural_a', 32, 6)
    L.put('details', 'tag_toy', 38, 11)
    L.put('details', 'tag_kotti', 125, 7)
    L.put('details', 'poster_gig', 19, 9)
    L.put('details', 'poster_party', 26, 9)
    L.put('details', 'poster_dub', 57, 9)
    L.put('details', 'stickers', 100, 10)
    L.put('details', 'tag_star', 39, 9)
    L.put('details', 'tag_eye', 91, 10)
    L.put('details', 'sat_dish', 23, 3)
    L.put('details', 'sign_weser', 20, 8)
    L.put('details', 'mural_b', 141, 5)
    L.put('details', 'mural_bear', 64, 3)
    L.put('details', 'poster_gig', 62, 10)
    L.put('details', 'poster_dub', 73, 10)

    # -------------------------------------------------- street furniture
    for x in (8, 29, 46, 60, 75, 97, 119, 136, 146):
        L.put('props', 'lamp', x, 9)
    for x in (19, 41, 101):
        L.put('props', 'bin_orange', x, 11)
    L.put('props', 'bikes', 26, 11)
    L.put('props', 'bike_rack', 54, 12)
    L.put('props', 'postbox', 39, 11)
    L.put('props', 'pot_plant', 17, 12)
    L.put('props', 'pot_plant', 107, 12)
    L.put('props', 'poller', CROSSING - 1, 12)
    L.put('props', 'poller', CROSSING + 4, 12)
    L.put('props', 'ampel_red', CROSSING - 1, 9)
    L.put('props', 'ampel_red', CROSSING + 3, 9)
    L.put('props', 'haltestelle', 111, 9)
    L.put('props', 'bench', 109, 12)
    fence(L, 122, 3)
    L.put('yard', 'weeds_b', 123, 12)
    # rubbish out for collection, in front of the player (kept clear of doors, markers and NPCs)
    L.put('front', 'bin_black_full', 33, 11)
    L.put('front', 'trash_bags', 35, 12)
    L.put('front', 'bin_black', 120, 11)
    L.put('front', 'trash_bags', 130, 12)
    L.put('front', 'trash_bag', 132, 12)

    # --------------------------------------------------------------- the plaza
    L.put('front', 'tree', 57, 6)
    for x in (61, 66, 71):
        L.put('details', 'lights', x, 9)       # behind the lamp posts they hang from
    L.put('props', 'bench', 67, 12)
    L.put('props', 'normaluhr', 74, 7)
    L.put('props', 'pingpong_table', 77, 12)
    L.put('props', 'ubahn_entrance', 81, 8)
    L.put('props', 'litfass', 85, 9)

    # ---------------------------------------------------------------- far
    L.layers['far']['data'] = [-1] * (W * H)
    x = 0
    seq = ['skyline_b', 'skyline_a', 'skyline_c', 'skyline_b', 'skyline_a', 'skyline_c']
    i = 0
    while x < 106:                                 # half the level width plus a screen, for the parallax
        name = seq[i % len(seq)]
        b = L.catalog['blocks'][name]
        L.put('far', name, x, 12 - b['h'])
        x += b['w']
        i += 1
    for x in range(0, 106):
        L.put('far', 'skyline_fill', x, 12)
        L.put('far', 'skyline_fill', x, 13)
        L.put('far', 'skyline_fill', x, 14)
    L.put('far', 'fernsehturm', 46, 4)
    L.put('far', 'moon', 28, 1)
    for i in range(30):
        L.put('far', rng.choice(['star_a', 'star_b']), rng.randint(0, 65), rng.randint(0, 5))
    L.put('far', 'moon', 28, 1)
    star_rng = random.Random(4)
    for i in range(20):
        L.put('far', star_rng.choice(['star_a', 'star_b']), star_rng.randint(66, 105), star_rng.randint(0, 5))

    # -------------------------------------------------------------- markers
    L.put('markers', 'marker_start', 3, 12)
    L.put('markers', 'marker_smoker', 11, 12)
    L.put('markers', 'marker_jule', 24, 12)        # on the stoop of her building, next door to the Späti
    L.put('markers', 'marker_busker', 64, 12)
    L.put('markers', 'marker_drinkers', 67, 12)
    L.put('markers', 'marker_drinkers', 68, 12)
    L.put('markers', 'marker_fire', 71, 12)
    L.put('markers', 'marker_firefolk', 71, 11)    # round the bin; one row up because a tile holds one marker
    L.put('markers', 'marker_weirdo', 74, 12)
    L.put('markers', 'marker_pingpong', 78, 12)
    L.put('markers', 'marker_ubahn', 82, 12)
    L.put('markers', 'marker_ubahn', 83, 12)
    L.put('markers', 'marker_cat', 92, 12)
    L.put('markers', 'marker_cop', 99, 12)
    L.put('markers', 'marker_dealer', 125, 12)     # on the wall under the KOTTI tag, next to the closed-down shop

    for x in (8, 21, 30, 40, 47, 55, 61, 76, 89, 95, 105, 113, 118, 137, 150, 160):    # empties, clear of doors and people
        L.put('markers', 'marker_bottle', x, 12)

    # Built last, with its own random generator, so changes to the lot leave the street before it alone
    vacant_lot(L, 155, 12, random.Random(2))
    rng.seed(3)
    apartment_building(167, 'door_apt_green', 'b')
    L.put('props', 'lamp', 169, 9)
    L.put('details', 'poster_party', 176, 9)
    return L


def vacant_lot(L, x0, w, rng):
    """An empty lot between the houses: no building, open sky (the far skyline shows through), trodden earth,
    weeds, a birch and dumped rubbish, behind a chain-link fence along the pavement."""
    for x in range(x0, x0 + w):
        L.put('details', 'lot_dirt_top_' + rng.choice('aab'), x, 11)
        L.put('details', 'lot_dirt', x, 12)
    for dx, name in ((0, 'lot_mound'), (3, 'weeds_b'), (4, 'rubble'), (6, 'weeds_a'), (9, 'mattress'), (11, 'weeds_b')):
        L.put('yard', name, x0 + dx, 11)
    L.put('yard', 'birch', x0 + 7, 7)
    L.put('yard', 'tyres', x0 + 1, 12)
    L.put('yard', 'shopping_cart', x0 + 3, 12)
    L.put('yard', 'pallet', x0 + 8, 12)
    fence(L, x0, w, {2: 'fence_mesh_b', 5: 'fence_sign', 9: 'fence_mesh_torn'})


def fence(L, x0, w, special=()):
    """A chain-link fence standing on the pavement from x0 for w tiles: end posts, a post every 4 tiles, plain
    mesh in between. `special` maps an offset to another panel (fence_mesh_b, fence_mesh_torn, fence_sign)."""
    top = GROUND - 3
    for dx in range(w):
        L.put('props', 'fence_end_l' if dx == 0 else 'fence_end_r' if dx == w - 1 else
              'fence_post' if dx % 4 == 0 else 'fence_mesh_a', x0 + dx, top)
    for dx, name in dict(special).items():
        L.put('props', name, x0 + dx, top)
