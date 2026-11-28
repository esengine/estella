---
section: Fixed
commits:
  - fix(tilemap): honor resolved tile counts in the renderer
---
**Tilemap rendering respects known tileset ID ranges.** An ID in a gap between tilesets or beyond the last tileset no longer draws a spare image cell. The renderer updates when the layer's tileset count changes.
