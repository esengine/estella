---
section: Fixed
commits:
  - fix(terrain): balance neighbouring patches at low detail
---
**Terrain stays connected at low detail.** The terrain quadtree limits the difference in detail across shared edges so mountains and ridges stay closed as the camera moves.
