"""The Dynamic GI check on a scene with a far larger box than its room: the window scene of le_scene.py, against Blender's Cycles.

python tools/render-lab/le_oracle.py                run the engine side (export + hidden shot) and check it against le_reference.json
python tools/render-lab/le_oracle.py --reference    rebuild le_reference.json from output/render-lab/local-exposure/ref_le_window.png (see le_ref.py)

gi_oracle.py's rooms are a few metres across and nothing else: every box is of a size with the rest. Here a room four metres wide stands
beside a yard 24 m wide under a sky panel 36 m wide, which is the scene that drew its walls 70 cm thick and its crates black while every
room of gi_oracle.py passed (a box's field was sampled at a sixtieth of the LARGEST box's side). What is asserted is each region's linear
green as a share of Cycles', in a band about what was measured 2026-12-07 with the field following the camera at a 10 cm cell: 0.60 to
0.82 (before, 0.00 to 2.15).
"""
import json
import os
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'output', 'render-lab', 'local-exposure')
REFERENCE = os.path.join(HERE, 'le_reference.json')
# Where each region is in the 1280 x 720 picture (the camera is the scene's own), and the band its share of Cycles' light is held to.
REGIONS = {'right wall': (1050, 300), 'left wall': (150, 300), 'ceiling': (640, 60), 'floor': (640, 620), 'back wall': (440, 300),
           'red crate front': (880, 580), 'blue crate front': (350, 660), 'shelf front': (390, 430)}
BAND = (0.45, 1.30)
RADIUS = 10


def read(path):
    c = np.array(Image.open(path).convert('RGB')).astype(float) / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return {name: lin[y - RADIUS:y + RADIUS, x - RADIUS:x + RADIUS].reshape(-1, 3).mean(0).tolist() for name, (x, y) in REGIONS.items()}


def main():
    if '--reference' in sys.argv:
        json.dump({'source': 'Blender Cycles, 12 bounces, the boxes, sun and sky panel of le_scene.py (tools/render-lab/le_ref.py); linear RGB mean over a 20 px square at each region',
                   'regions': read(os.path.join(OUT, 'ref_le_window.png'))}, open(REFERENCE, 'w'), indent=1)
        print('wrote', REFERENCE)
        return 0
    reference = json.load(open(REFERENCE))['regions']
    picture = os.path.join(OUT, 'le_oracle.png')
    if os.path.exists(picture):
        os.remove(picture)
    env = dict(os.environ, BACKEND='webgpu', HEADLESS_GPU='1', FILL='0', OUT=OUT.replace('\\', '/'),
               EFFECTS=json.dumps([{'type': 'dynamicGI', 'enabled': True, 'uniforms': {'u_cellSize': 10}}]))
    for name in ('PROJECT', 'SUN_INTENSITY', 'SUN_ELEV', 'SUN_AZIM'):
        env.pop(name, None)
    result = subprocess.run([shutil.which('bash') or 'bash', os.path.join(HERE, 'le-run.sh'), 'oracle'], env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf8', errors='replace')
    if result.returncode != 0 or not os.path.exists(picture):
        raise SystemExit('no picture\n' + (result.stdout + result.stderr)[-600:])
    engine = read(picture)
    failures = []
    for name in REGIONS:
        share = engine[name][1] / max(reference[name][1], 1e-6)
        ok = BAND[0] <= share <= BAND[1]
        print('%-18s cycles %.3f  engine %.3f  share %.2f%s' % (name, reference[name][1], engine[name][1], share, '' if ok else '   OUT OF BAND'))
        if not ok:
            failures.append('%s: share %.2f' % (name, share))
    print('window scene check ' + ('FAILED:\n   ' + '\n   '.join(failures) if failures else 'passed'))
    return 1 if failures else 0


sys.exit(main())
