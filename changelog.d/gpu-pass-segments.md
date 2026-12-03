---
section: Fixed
commits:
  - fix(tools): report full GPU passes alongside shader segments
---
**Detailed renderer benchmarks report full GPU pass times.** The terrain and draw submission tools combine each frame's shader segments into pass totals and retain the individual timings for comparison.
