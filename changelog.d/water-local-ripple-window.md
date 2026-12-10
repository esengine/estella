---
section: Fixed
commits:
  - fix(water): keep local ripple windows precise in large worlds
---
**Local water ripples stay visible in large worlds.** The surface, its optical data and river currents sample the same local grids, keeping disturbances and rain rings in place when the render origin moves.
