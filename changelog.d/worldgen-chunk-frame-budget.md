---
section: Changed
commits:
  - perf(worldgen): spread scenery chunk planning across frames
---
**Large terrain scenes stream scenery with fewer stalls.** When placement planning runs on the main thread, scenery chunks such as vegetation and distant plants can span several frames. Each chunk appears once it is complete, with the same placements and layout.
