---
section: Fixed
commits:
  - fix(tilemap): ignore missing tiles in sparse Tiled collections
---
**Tiled image collections skip holes left by removed tiles.** An ID without a tile image no longer creates a tile object, collision, custom properties or an animation frame. Existing tiles retain their authored IDs even in sparse collections.
