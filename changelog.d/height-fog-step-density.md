---
section: Fixed
commits:
  - fix(render): integrate density across height fog light steps
---
**Sunlight in height fog stays even across distant surfaces.** Over flat terrain, each volumetric light step now integrates the fog density over its full span. Jitter still samples shadows and clouds, while the amount of fog in a step stays consistent.
