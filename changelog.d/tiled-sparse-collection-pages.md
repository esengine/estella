---
section: Changed
commits:
  - perf(tilemap): page sparse Tiled image collections
---
**Sparse Tiled image collections use smaller texture pages.** Large gaps between tile IDs no longer need space in a single atlas. Maps keep their authored tile IDs.
