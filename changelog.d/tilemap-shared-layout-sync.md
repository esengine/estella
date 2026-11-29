---
section: Changed
commits:
  - perf(tilemap): share stable grid layouts with collision sync
---
**Static tilemap layers reuse their layout during synchronization.** Picking and collision consume the same layout, reducing per-frame work on scenes with many layers.
