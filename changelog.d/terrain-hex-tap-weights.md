---
section: Changed
commits:
  - perf(render): skip negligible terrain hex samples
---
**Terrain Layers spends fewer texture reads on close ground.** Its anti-tiling shader keeps the full height, roughness and occlusion blend and skips colour and normal reads for hex cells with negligible weight.
