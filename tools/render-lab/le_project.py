"""The local-exposure lab scene: a dim room and, through its window, a yard in the sun under a bright sky.
python le_project.py <projectDir>   (env as gi_project.py: BACKEND, EFFECTS, Q, SUN_INTENSITY; FILL scales the sky light, 0 for none; SUN_ELEV and SUN_AZIM turn the sun,
35 and 240 bring it in through the window onto the floor and the crate)

One exposure cannot hold both halves of this picture: set for the room, the yard is white; set for the yard, the room is black.
The scene is written in gi_specs' form and handed to gi_project.py, so the two labs are built by one piece of code.
"""
import os
import runpy
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gi_specs as S  # noqa: E402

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

S.GI['le_window'] = dict(cam=((0.0, 150.0, -230.0), (0.0, 125.0, 250.0), 62.0), boxes=boxes, emission=1.5,
                         # From behind the camera, over the roof: the yard and the near faces of what stands in it are lit, the room is not.
                         sun=dict(dir=S.sun_dir(float(os.environ.get('SUN_ELEV', '40')), float(os.environ.get('SUN_AZIM', '20'))), intensity=2.0))
sys.argv = [os.path.join(HERE, 'gi_project.py'), sys.argv[1], 'le_window']
runpy.run_path(sys.argv[0], run_name='__main__')

# The room's fill: a sky light (grey-blue from above, the floor's brown from below). Flat beside a bounce, and the same on every
# backend and every run, which is what a comparison of exposures wants. FILL=0 leaves it out, for a GI effect to do the filling.
if os.environ.get('FILL', '1') != '0':
    import json
    path = sys.argv[1] + '/assets/scenes/lab.esscene'
    scene = json.load(open(path))
    scene['entities'].append({'id': 9, 'name': 'Fill', 'parent': None, 'children': [], 'visible': True, 'components': [
        {'type': 'Transform', 'data': {}},
        {'type': 'Light', 'data': {'type': 2, 'color': {'r': 0.75, 'g': 0.82, 'b': 1.0, 'a': 1}, 'intensity': float(os.environ.get('FILL', '1')) * 0.20,
                                   'hemisphere': True, 'groundColor': {'r': 0.45, 'g': 0.32, 'b': 0.22, 'a': 1}, 'enabled': True}}]})
    json.dump(scene, open(path, 'w'), indent=1)
