---
section: Changed
commits:
  - perf(terrain): skip procedural weights for painted samples
---
**Painted terrain pages build faster.** Page generation uses valid splatmap weights directly and calculates procedural height-and-slope weights only where the terrain needs them.
