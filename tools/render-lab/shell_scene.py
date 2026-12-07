"""A closed room modelled as ONE mesh (an outer shell facing out, an inner one facing in), a block in it, a lamp inside and the sun outside.

`register()` adds two labs to gi_specs.GI: `gi_shell`, the room as that one mesh, and `gi_shell_boxes`, the same room of six boxes, which
is what the first should look like. A mesh's distance field once read the air of such a room as the inside of a solid, and its six cards
are drawn from outside, so they hold none of its inner faces: with the sun on the roof, any light on the walls that the lamp did not put
there came through them.

    python tools/render-lab/shell_project.py <projectDir> gi_shell|gi_shell_boxes      env as gi_project.py; MESH_BOXES=1 for gi_shell
"""
import os

import gi_specs as S

WALLS = ('floor', 'left', 'right', 'back', 'front', 'ceiling')


def register():
    boxes = [(n, c, s, S.WHITE) for n, c, s, _ in S.room()]
    inside = [b for b in boxes if b[0] not in WALLS]
    # LAMP=0 puts the lamp out: with the sun on the roof and nothing lit inside, whatever the room shows came through its walls.
    lamp = dict(pos=(0.0, 200.0, 50.0), intensity=0.3 * float(os.environ.get('LAMP', '1')), radius=600.0)
    sun = dict(dir=S.sun_dir(40.0, 60.0), intensity=1.0)
    S.GI['gi_shell_boxes'] = dict(cam=S.CAM_IN, boxes=boxes, sun=sun, point=lamp)
    # The shell: the room's inner size and a wall out on every side.
    shell = ('shell', (0.0, S.H / 2, 0.0), (S.W + 2 * S.T, S.H + 2 * S.T, S.D + 2 * S.T), S.WHITE)
    S.GI['gi_shell'] = dict(cam=S.CAM_IN, boxes=[shell] + inside, sun=sun, point=lamp, shell=S.T)
