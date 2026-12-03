---
section: Changed
commits:
  - perf(render): skip draw preparation for invisible placement sets
---
**The renderer does less work preparing dense foliage.** Mesh instance sets are filtered before preparing their materials and depth programs, and draw setup writes only the records it submits.
