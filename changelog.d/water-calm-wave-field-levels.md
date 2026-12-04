---
section: Changed
commits:
  - perf(water): omit calm wave field tiles
---
**The water wave field shares one texture tile across calm levels.** Levels too coarse for any wave still blend with their neighbours. The remaining tiles skip phase calculations for waves too short to contribute.
