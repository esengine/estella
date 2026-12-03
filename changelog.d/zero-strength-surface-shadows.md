---
section: Changed
commits:
  - perf(render): skip surface shadows at zero strength
---
**Lights with zero Shadow Strength skip surface shadow sampling.** This reduces shading work on 2D and 3D surfaces when a light's shadows are fully faded out.
