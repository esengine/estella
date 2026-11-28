---
section: Fixed
commits:
  - fix(tilemap): retry unavailable collision snapshots
---
**Tilemap collisions stay active when layer data is temporarily unavailable.** The runtime keeps the last successful collision state and retries the pending tile edit. A successfully read empty layer still removes its colliders.
