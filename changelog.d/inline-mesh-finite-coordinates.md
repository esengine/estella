---
section: Fixed
commits:
  - fix(render): reject nonfinite inline mesh positions before upload
---
**Invalid vertex positions leave the previous inline mesh intact.** NaN, infinity, and coordinates that overflow Float32 are rejected before upload. The last valid geometry stays available to rendering, picking, and scene saving.
