---
section: Fixed
commits:
  - fix(render): stabilize wet ground highlights as the camera moves
---
**Wet ground highlights stay steadier as the camera moves.** The rain effect filters water-film reflections where surface normals vary across a pixel, reducing bright speckles on detailed surfaces such as terrain.
