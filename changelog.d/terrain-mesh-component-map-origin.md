---
section: Fixed
commits:
  - fix(terrain): preserve component map detail on rebased terrain meshes
---
**Terrain mesh maps keep their detail in large worlds.** Colour, ambient occlusion, and horizon maps mapped over terrain bounds use a precise local rectangle when the render origin moves.
