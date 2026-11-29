---
section: Fixed
commits:
  - fix(tilemap): restore authored layout on replacement grids
---
**Replacement tile grids keep their authored layout.** Rebuilding the native grid restores the layer origin and orientation, including isometric picking on finite maps.
