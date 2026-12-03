---
section: Changed
commits:
  - perf(terrain): skip side projection math on gentle ground
---
**Gentle terrain draws with less shader work.** Terrain Layers and the surface bake compute side projection weights and rock bed variation only where the slope can use them.
