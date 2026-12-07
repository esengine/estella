"""The Cycles picture of the local-exposure lab scene (le_scene.py), drawn by gi_ref.py.
blender --background --python le_ref.py -- <out.png>   (env SAMPLES, SUN_ELEV, SUN_AZIM as le_project.py)
"""
import os
import runpy
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import le_scene  # noqa: E402

le_scene.register()
out = sys.argv[sys.argv.index('--') + 1]
sys.argv = sys.argv[:sys.argv.index('--') + 1] + ['le_window', out]
runpy.run_path(os.path.join(HERE, 'gi_ref.py'), run_name='__main__')
