---
section: Changed
commits:
  - perf(terrain): skip white texture sampling on untextured stock ground
---
**Terrain without an assigned material or layer assets skips sampling four white placeholder textures.** The stock shader keeps the painted colours, variation and height blending. Custom terrain materials still sample their textures.
