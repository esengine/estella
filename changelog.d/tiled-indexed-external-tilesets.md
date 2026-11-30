---
section: Fixed
commits:
  - fix(tilemap): ship images of indexed external tilesets
---
**Tiled maps can export indexed external tilesets without a `.tsj` suffix.** The asset index follows the map's tileset link and the cooker includes its images with the same relative-path rules used at runtime.
