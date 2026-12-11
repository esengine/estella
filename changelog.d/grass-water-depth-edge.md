---
section: Fixed
commits:
  - fix(foliage): respect grass water depth limits at shorelines
---
**Grass respects its water depth limit at the shoreline.** Cells crossing the depth limit place each blade with the same water query as other foliage, so grass grows only where the water is shallow enough for that field.
