---
section: Fixed
commits:
  - fix(render): reproject sky fog history for orthographic views
---
**Volumetric height fog has smoother sky shadows in orthographic views.** Parallel sky rays reuse the previous frame's samples at the corresponding screen position, and a changed ray still discards its old shadow history.
