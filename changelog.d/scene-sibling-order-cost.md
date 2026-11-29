---
section: Changed
commits:
  - perf(scene): limit sibling order work to conflicting groups
---
**Large scene hierarchies do less work to apply saved sibling order.** The loader and editor reuse the existing row order where it agrees with the saved child lists. Scenes with a few reordered groups only index rows in those groups.
