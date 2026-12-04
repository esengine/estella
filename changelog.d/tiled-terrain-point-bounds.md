---
section: Fixed
commits:
  - fix(terrain): respect tiled terrain bounds in point queries
---
**Tiled terrain reports ground only within its footprint.** Ground queries outside a tiled heightmap no longer read its edge tile or use its height to level nearby ground. Streamed landscape meshes also respect the terrain boundary.
