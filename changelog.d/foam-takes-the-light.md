---
section: Changed
commits:
  - "feat(water): foam stands up from the water for the light"
---
**Foam is lit as a layer with a thickness, not as white laid flat on the water.** Where its cover changes (round a hole, at its edge, between a sheet and the streaks it thins into) its surface slopes, and the light it takes follows that slope: a bore's white water shows the churn in it. `u_foamRelief` on the Water material says how much (1 by default, 0 lights it flat as before).
