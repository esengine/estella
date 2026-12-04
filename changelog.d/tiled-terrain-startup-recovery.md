---
section: Fixed
commits:
  - fix(terrain): retry tiled ground when its startup inputs change
---
**Tiled terrain recovers when its missing manifest or overview image is repaired.** Source updates also restart tiled terrain that is still loading, so an older file read cannot publish over the newer ground and collision.
