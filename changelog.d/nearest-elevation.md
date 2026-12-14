---
section: Added
commits:
  - feat(gameplay): include elevation in nearby entity and marker queries
---
**Interaction queries can account for height differences.** Pass `elevation` to `nearestEntities` or `nearestMarkers` to use full 3D distance for reach and ordering. Existing XY and XZ queries keep their planar distances.
