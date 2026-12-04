---
section: Fixed
commits:
  - fix(terrain): retain collision when a tile grid keeps the same ground
---
**Subdividing or merging a loaded terrain keeps its collision until the replacement chunks are published.** Tile streaming and collision use the same footprint to tell a grid change from ground that was actually removed.
