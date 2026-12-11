---
section: Fixed
commits:
  - fix(water): keep caustics when the optical bake fails
---
**Shallow water keeps its light patterns if wave-caustic baking fails.** Both the surface and underwater views fall back to procedural caustics, and the failed bake releases its textures.
