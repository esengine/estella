"""The Dynamic GI check on a scene with a far larger box than its room: the window scene of le_scene.py, against Blender's Cycles.

python tools/render-lab/le_oracle.py                run the engine side (export + hidden shot) and check it against le_reference.json
python tools/render-lab/le_oracle.py --reference    rebuild le_reference.json from output/render-lab/local-exposure/ref_le_window.png (see le_ref.py)

gi_oracle.py's rooms are a few metres across and nothing else: every box is of a size with the rest. Here a room four metres wide stands
beside a yard 24 m wide under a sky panel 36 m wide, which is the scene that drew its walls 70 cm thick and its crates black while every
room of gi_oracle.py passed (a box's field was sampled at a sixtieth of the LARGEST box's side). What is asserted is each region's linear
green as a share of Cycles', in a band about what was measured 2026-12-07 with the field following the camera at a 10 cm cell: 0.80 to
0.86 (0.72 to 0.86 before a hit was carried along its ray to the card, the ceiling the 0.72; 0.60 to 0.82 while every body was grown half a cell and a ray started 1.6 cells off; 0.00 to 2.15 before that).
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
           'red crate front': (880, 580), 'blue crate front': (350, 660), 'shelf front': (390, 430),
           # On the edge of the sill's shadow, 62 cm from the far wall: 1.35 of Cycles while a ray started above its point and saw over the sill.
           'floor by the sill': (640, 540)}
EDGES = ('floor by the sill',)
BAND = (0.65, 1.20)
# A 33 cm cell is coarser than the crates are apart from the walls and gathers less behind them; what it is held to is the top, which
# the white band broke by tens of times.
COARSE_BAND = (0.45, 1.30)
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
    failures = []
    # Twice: as the effect comes (no cell size: a scene this large is followed at 10 cm), and at a 33 cm cell, three times a wall's
    # thickness, where a probe on a wall was turned to face out through it and drew a white band round the window (2026-12-06).
    for cell, name, band in ((0, 'oracle', BAND), (33, 'oracle_coarse', COARSE_BAND)):
        picture = os.path.join(OUT, 'le_%s.png' % name)
        if os.path.exists(picture):
            os.remove(picture)
        env = dict(os.environ, BACKEND='webgpu', HEADLESS_GPU='1', FILL='0', OUT=OUT.replace(os.sep, '/'),
                   EFFECTS=json.dumps([{'type': 'dynamicGI', 'enabled': True, 'uniforms': {'u_cellSize': cell}}]))
        for key in ('PROJECT', 'SUN_INTENSITY', 'SUN_ELEV', 'SUN_AZIM'):
            env.pop(key, None)
        for attempt in range(2):  # an export now and then fails outright (a locked folder); once more is enough
            result = subprocess.run([shutil.which('bash') or 'bash', os.path.join(HERE, 'le-run.sh'), name], env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf8', errors='replace')
            if result.returncode == 0 and os.path.exists(picture):
                break
        if result.returncode != 0 or not os.path.exists(picture):
            raise SystemExit('no picture: ' + (result.stdout + result.stderr)[-600:])
        engine = read(picture)
        print('u_cellSize %d' % cell)
        for region in REGIONS:
            # Where a shadow's edge falls is not asked of a cell the edge is narrower than (1.19 and 1.34 on two days' builds).
            if cell > 10 and region in EDGES:
                continue
            share = engine[region][1] / max(reference[region][1], 1e-6)
            ok = band[0] <= share <= band[1]
            print('  %-18s cycles %.3f  engine %.3f  share %.2f%s' % (region, reference[region][1], engine[region][1], share, '' if ok else '   OUT OF BAND'))
            if not ok:
                failures.append('u_cellSize %d, %s: share %.2f' % (cell, region, share))
    print('window scene check ' + ('FAILED:\n   ' + '\n   '.join(failures) if failures else 'passed'))
    return 1 if failures else 0


sys.exit(main())
