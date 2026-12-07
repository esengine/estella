"""The local-exposure lab scene, in gi_specs' form: a dim room and, through its window, a yard in the sun under a bright sky.

`register()` adds it to gi_specs.GI as `le_window`, for gi_project.py (the engine's project, by le_project.py) and gi_ref.py (Blender's
Cycles picture, by le_ref.py) to build from the one list.
"""
import os

import gi_specs as S

W, H, D, T = 400.0, 300.0, 500.0, 10.0
WALL, WOOD = (0.40, 0.40, 0.42), (0.45, 0.30, 0.20)
# The window in the far wall: x from -110 to 110, y from 70 to 230.
X0, X1, Y0, Y1 = -110.0, 110.0, 70.0, 230.0
ZB = D / 2 + T / 2

boxes = [
    ('floor', (0, -T / 2, 0), (W + 2 * T, T, D + 2 * T), WOOD),
    ('ceiling', (0, H + T / 2, 0), (W + 2 * T, T, D + 2 * T), WALL),
    ('wall_l', (W / 2 + T / 2, H / 2, 0), (T, H, D), WALL),
    ('wall_r', (-W / 2 - T / 2, H / 2, 0), (T, H, D), WALL),
    ('wall_front', (0, H / 2, -ZB), (W + 2 * T, H, T), WALL),
    ('back_l', ((X1 + W / 2) / 2, H / 2, ZB), (W / 2 - X1, H, T), WALL),
    ('back_r', ((X0 - W / 2) / 2, H / 2, ZB), (X0 + W / 2, H, T), WALL),
    ('back_low', (0, Y0 / 2, ZB), (X1 - X0, Y0, T), WALL),
    ('back_high', (0, (Y1 + H) / 2, ZB), (X1 - X0, H - Y1, T), WALL),
    # In the room, in its shade.
    ('crate_red', (-110, 40, 60), (80, 80, 80), (0.70, 0.15, 0.12)),
    ('crate_blue', (95, 30, -20), (60, 60, 60), (0.15, 0.25, 0.70)),
    ('shelf', (150, 75, 150), (60, 150, 90), (0.55, 0.50, 0.35)),
    # The yard, in the sun.
    ('yard', (0, -T / 2 - 1, 900), (2400, T, 1300), (0.62, 0.56, 0.44)),
    # Past where the building's own shadow ends (about z = 620), so the faces the camera sees are in the sun.
    ('hedge', (-120, 60, 800), (170, 120, 90), (0.20, 0.55, 0.18)),
    ('post', (130, 50, 760), (80, 100, 80), (0.80, 0.65, 0.15)),
    ('tower', (10, 190, 1100), (200, 380, 200), (0.80, 0.50, 0.42)),
    # The sky: a bright wall far behind the yard.
    ('panel', (0, 500, 1500), (3600, 2000, 10), (1, 1, 1)),
]

def register():
    S.GI['le_window'] = dict(cam=((0.0, 150.0, -230.0), (0.0, 125.0, 250.0), 62.0), boxes=boxes, emission=1.5,
                             # From behind the camera, over the roof: the yard and the near faces of what stands in it are lit, the room is not.
                             sun=dict(dir=S.sun_dir(float(os.environ.get('SUN_ELEV', '40')), float(os.environ.get('SUN_AZIM', '20'))), intensity=float(os.environ.get('SUN_INTENSITY', '2.0'))))
