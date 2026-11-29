---
section: Changed
commits:
  - perf(tilemap): skip cleanup scans while world structure is stable
---
**Static tilemaps spend less time checking layer ownership.** The runtime scans for stale layers after structural changes or a world reset.
