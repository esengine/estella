---
section: Changed
commits:
  - perf(terrain): normalize streamed paint buffers in place
---
**Painted terrain pages spend less CPU time normalizing material weights.** Legacy weight maps normalize across both banks in place, retaining procedural paint for blank samples.
