---
section: Changed
commits:
  - perf(terrain): skip triangle tests outside a ray segment's height range
---
**Terrain raycasts spend less time crossing cells above or below the ground.** The ray checks triangles only where their height range can overlap the segment through that cell.
