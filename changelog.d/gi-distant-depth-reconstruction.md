---
section: Fixed
commits:
  - fix(render): share precise distant depth reconstruction with global illumination
---
**Global illumination reconstructs distant surfaces with the same precision as fog.** The dynamic and voxel lighting passes now use the renderer's shared depth reconstruction for surfaces near the end of a perspective depth buffer.
