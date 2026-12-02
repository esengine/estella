---
section: Changed
commits:
  - perf(render): reuse staging after full mesh instance uploads
---
**Full mesh instance uploads reuse the upload buffer as the next comparison snapshot.** Moving views that replace every instance row avoid copying that data again on the CPU.
