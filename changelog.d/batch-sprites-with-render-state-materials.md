---
section: Changed
commits:
  - perf(render): batch sprite textures with built-in material shaders
---
**Sprites that share a material using the built-in shader can batch across textures.** Materials used to set blend or depth state keep their painting order and can draw more sprites per call.
