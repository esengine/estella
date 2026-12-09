---
section: Changed
commits:
  - perf(render): share water flow and caustic shader evaluation
---
**Water shaders start faster on WebGL2.** The surface shader shares its wave sampling across still and flowing water, and the surface and underwater shaders share the procedural caustic evaluation across fallback paths.
