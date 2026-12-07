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

import le_scene  # noqa: E402

le_scene.register()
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
