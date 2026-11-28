---
section: Changed
commits:
  - perf(world): stop Play proxy discovery after the first eligible surface
---
**Large streamed scenes can start faster in Play.** Far proxy discovery stops at the first eligible surface in each cell. The proxy still includes all eligible surfaces when the game first needs it.
