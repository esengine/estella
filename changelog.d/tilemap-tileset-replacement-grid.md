---
section: Fixed
commits:
  - fix(tilemap): reapply resolved tilesets when native grids change
---
**Rebuilt tile grids recover their tilesets automatically.** A replacement grid gets its atlas slots, tile animations, and properties even when the tileset assets themselves have stayed the same.
