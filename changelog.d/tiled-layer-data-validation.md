---
section: Fixed
commits:
  - fix(tilemap): validate Tiled layer cells and chunk geometry consistently
---
**Tiled maps report invalid tile IDs and chunk coordinates when loaded or exported.** Errors identify the layer and, for sparse maps, the chunk, so a tile ID cannot wrap to an unrelated tile and a malformed chunk cannot silently disappear.
