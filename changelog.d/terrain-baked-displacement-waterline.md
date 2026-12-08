---
section: Fixed
commits:
  - fix(terrain): shade baked waterlines at the rendered height
---
**Baked terrain follows the visible shoreline.** Cached and live terrain now apply wetness at the rendered height, so ground raised by a material layer stays dry on both sides of a cache boundary.
