---
section: Fixed
commits:
  - fix(terrain): support heightmaps with a single row or column
---
**Terrain supports heightmaps with a single row or column.** Rendering, height queries, collision and terrain brushes use the same heights across the single-sample axis, including flat ground from a one-pixel image.
