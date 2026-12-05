---
section: Fixed
commits:
  - fix(worldgen): measure planet placement slopes on the sphere
---
**Generated objects use the physical slope of planet terrain.** Slope limits and ground-aligned placements now account for the cube-to-sphere projection, so they agree on both sides of a face boundary.
