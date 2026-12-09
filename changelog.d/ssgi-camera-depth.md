---
section: Fixed
commits:
  - fix(render): preserve screen-space indirect light across camera projections
---
**Screen-space global illumination works with orthographic cameras and wide perspective views.** Orthographic views now receive reflected light from nearby visible surfaces. In wide perspective views the effect keeps logarithmic depth available, so color bounce can stay on without breaking distant terrain and water.
