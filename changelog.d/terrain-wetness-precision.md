---
section: Fixed
commits:
  - fix(terrain): preserve narrow shoreline gradients at high altitude
---
**Narrow terrain wetness bands stay smooth at high altitude.** Terrain and Terrain Layers evaluate the wetness gradient in frame-relative coordinates and retain the authored waterline's fractional height.
