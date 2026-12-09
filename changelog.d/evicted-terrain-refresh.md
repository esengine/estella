---
section: Fixed
commits:
  - fix(terrain): refresh pages after tile data leaves memory
---
**Terrain updates after its decoded tiles leave memory.** Changing a streamed height or paint image now refreshes render pages and collision built from the old tile. Tiles are read again when needed.
