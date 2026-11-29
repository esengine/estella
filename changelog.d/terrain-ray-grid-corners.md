---
section: Fixed
commits:
  - fix(terrain): traverse grid corners without sampling side cells
---
**Terrain picking crosses grid corners consistently.** Rays entering or passing through a corner can reach loaded terrain even when a cell off the ray is still unavailable.
