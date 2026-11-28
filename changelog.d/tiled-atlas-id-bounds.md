---
section: Fixed
commits:
  - fix(tilemap): preserve Tiled atlas ranges through runtime loading
---
**Imported Tiled maps honor their tilesets' declared tile counts.** Tile layers and tile objects skip IDs in atlas padding or gaps, and out-of-range grid tiles no longer contribute collision, properties or animation frames. Direct single-atlas imports still follow live texture and column changes from the layer.
