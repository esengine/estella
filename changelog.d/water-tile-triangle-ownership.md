---
section: Changed
commits:
  - perf(render): keep water triangle ownership when splitting tile tiers
---
**Water tile changes spend less CPU time rebuilding the surface.** Stitched triangles retain the near or distant shading of the tile that built them, and bodies with their own materials still select those materials from the water field.
