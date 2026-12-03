---
section: Changed
commits:
  - perf(terrain): rank page requests one level at a time
---
**Terrain and planet streaming spend less CPU time choosing the next pages.** Coarse pages still load first, and each level ranks by distance only when a request reaches it.
