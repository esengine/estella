---
section: Changed
commits:
  - perf(render): reuse optical paths while baking orbital skies
---
**Orbital sky reflections bake faster.** Directions at the same elevation share their atmospheric geometry and view extinction while still computing sunlight for their own direction.
