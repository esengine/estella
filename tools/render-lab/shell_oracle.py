"""The dynamic GI in a closed room that is ONE mesh (shell_scene.py): nothing of the sun on its roof shows inside, and under its lamp it
reads as the same room built of six boxes does.

    python tools/render-lab/shell_oracle.py

A mesh's six cards are drawn from outside. Until it had the six inner cards behind them (cardFormat.ts) a ray inside such a room found
no card for the wall it met: given the wall's outer face or the roof's instead, the room had the sun in it (0.11 to 0.27 of full white
with the lamp out); given nothing, it had the lamp's direct light and no bounce (0.17 on the back wall where the room of boxes reads
0.72). Measured 2026-12-07 with the inner cards: 0 in every pixel with the lamp out, 0.98 to 0.99 of the room of boxes with it on.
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
OUT = os.path.join(ROOT, 'output', 'render-lab', 'shell')
LEAK_LIMIT = 0.002
WALL = (640, 250)  # the back wall, in the 1280 x 720 picture


def shot(name, lamp):
    picture = os.path.join(OUT, 'le_%s.png' % name)
    if os.path.exists(picture):
        os.remove(picture)
    env = dict(os.environ, BACKEND='webgpu', HEADLESS_GPU='1', OUT=OUT.replace(os.sep, '/'), PROJECT='shell_project.py', LAB='gi_shell', MESH_BOXES='1',
               LAMP=str(lamp), EFFECTS=json.dumps([{'type': 'dynamicGI', 'enabled': True, 'uniforms': {}}]))
    env.pop('MESHSDF_SRC', None)
    for attempt in range(2):
        result = subprocess.run([shutil.which('bash') or 'bash', os.path.join(HERE, 'le-run.sh'), name], env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf8', errors='replace')
        if result.returncode == 0 and os.path.exists(picture):
            break
    if not os.path.exists(picture):
        raise SystemExit('no picture: ' + (result.stdout + result.stderr)[-600:])
    c = np.array(Image.open(picture).convert('RGB')).astype(float) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)[..., 1]


def main():
    failures = []
    dark = shot('oracle_dark', 0)
    print('lamp out: brightest pixel %.4f, %d pixels over %.3f' % (dark.max(), int((dark > LEAK_LIMIT).sum()), LEAK_LIMIT))
    if dark.max() > LEAK_LIMIT:
        failures.append('the sun shows inside the sealed room: %.4f' % dark.max())
    lit = shot('oracle_lit', 1)
    x, y = WALL
    wall = lit[y - 8:y + 8, x - 8:x + 8].mean()
    print('lamp on: back wall %.3f (0.73 in the room of boxes; 0.17 is the lamp alone)' % wall)
    if not 0.62 <= wall <= 0.80:
        failures.append('the back wall under the lamp reads %.3f, where the room of boxes reads 0.73 (held to 0.62 to 0.80)' % wall)
    print('one-mesh room check ' + ('FAILED:\n   ' + '\n   '.join(failures) if failures else 'passed'))
    return 1 if failures else 0


sys.exit(main())
