---
section: Fixed
commits:
  - fix(tilemap): validate sparse chunk bounds and skip unsaved cells
---
**Tiled maps report sparse chunks that reach beyond the engine's tile coordinates.** Loading and export check the same bounds. Legacy chunks that omit trailing empty cells load without scanning the omitted area.
