---
section: Changed
commits:
  - perf(worldgen): sample terrain height and normal together
---
**World generation reads the height and slope of a terrain point from the same triangle in one lookup.** This reduces ground sampling work when planning vegetation and scenery, both on the main thread and in planning workers.
