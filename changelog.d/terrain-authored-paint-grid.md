---
section: Fixed
commits:
  - fix(terrain): preserve authored tile paint resolutions during strokes
---
**Tiled terrain brushes can edit weight maps that differ in size from the height tile.** A stroke keeps the resolution and unpainted detail of each map, updates the overview, and keeps the original bytes for undo.
