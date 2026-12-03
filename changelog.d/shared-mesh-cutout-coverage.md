---
section: Changed
commits:
  - refactor(render): share the cutout coverage rule with the depth prepass
---
**Cutout model colour and depth passes share one alpha-to-coverage rule.** The shared calculation keeps leaf and fence edges aligned between the passes on WebGL2 and WebGPU.
