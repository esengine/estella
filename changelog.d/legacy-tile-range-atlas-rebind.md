---
section: Fixed
commits:
  - fix(editor): remeasure legacy tileset ranges on texture rebind
  - fix(editor): ship legacy tileset range refresh
---
**Legacy tilesets recalculate tile IDs when their atlas is rebound.** The tile painter and collision preview refresh the ranges derived from atlas dimensions, including the starting tile ID of each later tileset.
