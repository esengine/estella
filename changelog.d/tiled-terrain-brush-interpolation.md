---
section: Fixed
commits:
  - fix(terrain): refresh smooth tiled ground across brush edits
---
**Brush strokes on smooth tiled terrain refresh the adjacent pages that read the edited heights.** Finite heightmaps and tiled terrain share the refresh bounds calculation. Undo and redo refresh the same area, keeping terrain edges and slope-based materials in sync.
