---
section: Changed
commits:
  - perf(worldgen): read biome fields on demand
---
**Large 3D worlds plan vegetation faster.** Biome checks only work out the environment fields they read. The same placement rules apply on the main thread and in planning workers.
