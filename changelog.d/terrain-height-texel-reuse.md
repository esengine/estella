---
section: Changed
commits:
  - perf(terrain): reuse height texels in terrain and planet shaders
---
**Terrain and planet meshes fetch fewer height samples when drawing.** They use one texel at exact sample centres and reuse the original height when a vertex stays on the same sample during a level-of-detail transition. Between centres, the shader continues to decode all four heights before blending.
