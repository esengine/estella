---
section: Fixed
commits:
  - fix(terrain): update overview paint on its own sample grid
---
**Painting tiled terrain works with overview weight maps of a different size than the heightmap.** The overview blends the edited tile weights on each paint map’s own grid, keeps its image dimensions on save, and restores the same samples on undo.
