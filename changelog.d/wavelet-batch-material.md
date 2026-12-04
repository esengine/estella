---
section: Changed
commits:
  - perf(water): prepare wavelet materials once per batch
---
**Water spends less CPU time submitting batches of shoreline wavelets.** When waves settle across a water zone, each batch reuses the same material inputs for its successive steps.
