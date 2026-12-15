---
section: Fixed
commits:
  - fix(water): follow the rendered centre ray when placing ripple grids
---
**Ripples stay in view with long camera ranges.** Water disturbances and rain rings now follow the camera direction even when the far clipping plane loses precision. This keeps the simulation over the visible water without increasing the grid size.
