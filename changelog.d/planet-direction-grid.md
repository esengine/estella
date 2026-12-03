---
section: Changed
commits:
  - perf(planet): reuse face projections across terrain sample grids
---
**Planet terrain sampling uses less CPU when streaming pages and collision tiles.** The two systems share the same grid projection and reuse the projection of each row and column.
