---
section: Changed
commits:
  - perf(tilemap): copy native chunk snapshots in bulk
---
**Large tilemaps read back faster for collision and editor tools.** The SDK copies native chunk indexes and tile cells in bulk while keeping snapshots independent of the native heap and reusing unchanged chunks.
