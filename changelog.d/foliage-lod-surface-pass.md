---
section: Fixed
commits:
  - fix(render): preserve third placement LOD with the surface pass
---
**Instanced foliage keeps its third LOD alongside the surface pass.** Rendering, culling, and texture streaming use all three mesh levels, while effects that read the G-buffer still receive their separate surface record.
