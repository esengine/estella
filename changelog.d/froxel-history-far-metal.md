---
section: Fixed
commits:
  - "fix(render): temporal froxel fog keeps a lamp's edge far from the world origin on Metal - the history reprojection's eye term is guarded so the compiler cannot fold it into m * (origin + span), which dropped the span"
---
**Temporal froxel fog keeps a lamp's edge sharp far from the world origin on Apple GPUs.** With history on, the light
around a lamp hundreds of millions of units from the origin spread a fog cell past its edge. The compiler had merged
the camera's movement with each cell's offset, and at that distance the offset rounded away. The two are now kept apart.
