---
section: Fixed
commits:
  - fix(terrain): keep collision beside holes in tiled ground
---
**Sparse tiled terrain keeps collision on the ground next to a hole.** Collision and ground queries distinguish omitted tiles from heights that are still being read. Rays can cross an authored hole and hit the terrain beyond it.
