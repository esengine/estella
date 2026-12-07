"""The project of shell_scene.py's labs, by gi_project.py: python shell_project.py <projectDir> [gi_shell|gi_shell_boxes]   (or LAB in the environment, for le-run.sh)"""
import os
import runpy
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import shell_scene  # noqa: E402

shell_scene.register()
sys.argv = [os.path.join(HERE, 'gi_project.py'), sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.environ.get('LAB', 'gi_shell')]
runpy.run_path(sys.argv[0], run_name='__main__')
