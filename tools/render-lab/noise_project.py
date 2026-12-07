"""The sampling-noise lab scene: posts and a wall on open ground under a low sun whose only shadows are the screen-space ones.
python noise_project.py <projectDir>   (env as gi_project.py: BACKEND, EFFECTS, Q)

The sun casts no shadow map here, so every shadow in the picture is Contact Shadows' march: a few jittered rays a pixel with nothing
to blur them. What the jitter is drawn from is then the picture's grain, which is what this scene is for. Built by gi_project.py.
"""
import json
import os
import runpy
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gi_specs as S  # noqa: E402

GROUND, POST, WALL = (0.62, 0.58, 0.50), (0.75, 0.30, 0.22), (0.40, 0.48, 0.62)
boxes = [('ground', (0, -5, 200), (2400, 10, 2400), GROUND), ('wall', (-260, 60, 380), (40, 120, 420), WALL)]
for i in range(5):
    boxes.append(('post_%d' % i, (-120 + 110 * i, 70, 260 + 40 * (i % 2)), (26, 140, 26), POST))
boxes.append(('slab', (130, 12, 60), (220, 24, 120), (0.80, 0.78, 0.72)))

S.GI['noise'] = dict(cam=((0.0, 190.0, -260.0), (20.0, 20.0, 260.0), 55.0), boxes=boxes, sun=dict(dir=S.sun_dir(24.0, 115.0), intensity=1.6))
sys.argv = [os.path.join(HERE, 'gi_project.py'), sys.argv[1], 'noise']
runpy.run_path(sys.argv[0], run_name='__main__')

path = sys.argv[1] + '/assets/scenes/lab.esscene'
scene = json.load(open(path))
for entity in scene['entities']:
    for component in entity['components']:
        if component['type'] == 'Light' and component['data'].get('type') == 1:
            component['data']['meshShadows'] = False
scene['entities'].append({'id': 9, 'name': 'Fill', 'parent': None, 'children': [], 'visible': True, 'components': [
    {'type': 'Transform', 'data': {}},
    {'type': 'Light', 'data': {'type': 2, 'color': {'r': 0.75, 'g': 0.82, 'b': 1.0, 'a': 1}, 'intensity': 0.25, 'hemisphere': True,
                               'groundColor': {'r': 0.45, 'g': 0.40, 'b': 0.32, 'a': 1}, 'enabled': True}}]})
json.dump(scene, open(path, 'w'), indent=1)
