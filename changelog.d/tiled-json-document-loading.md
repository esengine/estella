---
section: Fixed
commits:
  - fix(tilemap): share Tiled JSON parsing across loading and export
---
**Tiled maps and external tilesets load and export with a UTF-8 BOM.** Loading and export also identify a malformed external tileset by filename instead of accepting an empty set of tiles.
