---
section: Changed
commits:
  - perf(render): sample only extrema for planet page bounds
---
**Planet pages take less CPU work to build their culling bounds.** Descendant pages use their four corners, and root faces also use the edge midpoints and centre. These points cover the same extrema as the denser grid.
