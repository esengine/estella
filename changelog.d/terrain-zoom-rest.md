---
section: Fixed
commits:
  - fix(terrain): restore zoom detail when the camera settles
---
**Terrain** restores ridge detail after a zoomed camera stops moving, so returning to a viewpoint no longer leaves it stuck at a coarser level.
