---
section: Fixed
commits:
  - fix(tilemap): use the scene physics scale for code-loaded maps
---
**Code-loaded Tiled maps size colliders using the scene’s pixels-per-unit setting.** Object colliders and tile shapes in finite and infinite maps use the Canvas scale, with the standard 100-pixel fallback.
