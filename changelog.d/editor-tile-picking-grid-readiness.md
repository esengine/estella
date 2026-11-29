---
section: Fixed
commits:
  - fix(tilemap): wait for the native grid before picking cells
  - fix(editor): avoid tile picks while a layer's grid is unavailable
---
**Tile brushes wait for the layer's grid to load.** Hover previews and paint tools no longer mistake an unavailable grid for the tile at (0, 0).
