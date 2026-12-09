---
section: Fixed
commits:
  - fix(terrain): keep heightfield slopes consistent across LODs
---
**Heightfield lighting and slope-based layer weights agree at shared samples across detail levels.** Terrain pages use the same slope sampling distance on CPU and GPU, including around runtime terrain modifiers. The radius covers at least one finest mesh cell to reduce striping from low-precision heightmaps.
