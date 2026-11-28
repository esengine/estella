---
section: Fixed
commits:
  - fix(world): migrate prefab roots before partitioning scenes
---
**Streamed worlds honor instance overrides on prefabs with legacy numeric entity IDs.** Edit, Play and export use the same migrated prefab data when assigning instances to cells and applying streamed-world settings.
