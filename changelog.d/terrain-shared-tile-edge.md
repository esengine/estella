---
section: Fixed
commits:
  - fix(terrain): preserve shared edges beside missing tiles
---
**Streamed terrain keeps the detail along a loaded tile's edges when its neighbour is unavailable.** Rendering and ground queries use the shared height and paint from the available tile, so a missing neighbour does not erase detail or collision at the loaded edge.
