"""The dynamic GI in a closed room that is ONE mesh (shell_scene.py): nothing of the sun on its roof may show inside.

    python tools/render-lab/shell_oracle.py

A mesh's six cards are drawn from outside and hold none of its inner faces, so a ray inside such a room finds no card for the wall it
meets. What it was given instead was the wall's outer face, or the roof's a hand above: sunlight in a sealed room, 0.11 to 0.27 of full
white with the lamp out (2026-12-07). With the lamp out every pixel is now 0, as it is in the same room of six boxes.

Wrong today, on purpose written down: with the lamp ON the room has the lamp's direct light and no bounce off its own walls (0.16 where
the room of boxes reads 0.72), because those walls have no cards. That is asserted too, as a ceiling: when a mesh's inner faces get
cards the number rises and this check says so.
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
    print('lamp on: back wall %.3f (0.72 in the room of boxes; 0.17 is the lamp alone)' % wall)
    if not 0.12 <= wall <= 0.30:
        failures.append('the back wall under the lamp reads %.3f: outside what a mesh with no inner cards gives (0.12 to 0.30)' % wall)
    print('one-mesh room check ' + ('FAILED:\n   ' + '\n   '.join(failures) if failures else 'passed'))
    return 1 if failures else 0


sys.exit(main())
