---
section: Fixed
commits:
  - fix(terrain): publish paint maps only when a brush changes weights
---
**Masked and ineffective terrain paint dabs preserve automatic layers.** On area heightfields and tiled terrain, a dab that writes no paint leaves the terrain's existing layer sources intact. Neighboring tiles can provide brush filter samples while keeping their inherited paint.
