---
section: Changed
commits:
  - perf(render): march height fog edge pixels at a quarter of the steps
---
**Volumetric height fog costs far less around foliage.** A pixel the half-size light pass has no matching ray for (a leaf edge, a ridge thinner than a texel) still marches its own ray, so it never takes the light of a longer one, but with a quarter of the steps from a start that moves every frame. In the terrain-water example the fog composite went from 8.0 to 2.6 ms at high quality.
