---
section: Fixed
commits:
  - fix(render): shade volumetric fog with the current sun light
---
**Volumetric fog follows changes in sunlight intensity and colour immediately.** Fog history stores scattering and visibility, and composition lights it with the current frame's sun.
