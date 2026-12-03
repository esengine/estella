---
section: Changed
commits:
  - perf(worldgen): pack cell keys for placement caches
---
**World generation spends less time looking up previously planned cells.** The planner uses compact keys for common grid coordinates and keeps the full coordinates outside that range.
