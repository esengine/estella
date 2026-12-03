---
section: Changed
commits:
  - perf(terrain): skip disabled layer shading effects
---
**Textured terrain spends less GPU time on disabled layer effects.** Terrain layer blending skips its procedural noise when the noise strength is zero, and textured planets using the layer images' own colours skip the extra paint tint.
