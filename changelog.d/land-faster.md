---
section: Changed
commits:
  - "perf(land): a bake keeps what the water made, and a big land bakes faster"
---
**Terrain edits come back much faster.** What a land's `wear` and `erode` steps made is kept, so changing a later step no longer works them again; automatic streams and sediment are quicker too. Above 513 samples a side, `deposit` no longer lays its sediment twice.
