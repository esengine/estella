---
section: Changed
commits:
  - perf(foliage): reuse plant placement records across mesh parts
---
**Streamed vegetation takes less CPU time to place.** Procedural and hand-placed foliage reuse each kind's packed transforms across its meshes and detail levels. Interactive foliage uploads its final placements once, including changes to individual plants.
