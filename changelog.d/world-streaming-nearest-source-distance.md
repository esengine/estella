---
section: Changed
commits:
  - perf(world): skip exact distances for sources that cannot change cell order
---
**World streaming uses less CPU to prioritize cells with many differently sized sources.** The streamer skips exact distance calculations for sources whose axis separation already exceeds the nearest known distance. Cells keep the same nearest-first order.
