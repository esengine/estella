---
section: Changed
commits:
  - perf(foliage): tune tree LOD independently of shadow range
---
**Terrain & Water draws fewer tree triangles in the meadow.** At high quality the sample switches to the first cheaper tree mesh at 50 metres and keeps the 120-metre shadow range. Plant definitions can set their own `shadowDistance` independently of the mesh switch.
