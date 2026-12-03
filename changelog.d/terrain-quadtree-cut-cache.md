---
section: Changed
commits:
  - perf(terrain): retain the settled quadtree cut
---
**Terrain reuses its LOD selection while the view and ground bounds stay the same.** Pages still stream and refresh as they become available, and the selection is recalculated when terrain, camera, or budget changes affect it.
