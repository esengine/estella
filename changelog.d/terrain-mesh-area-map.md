---
section: Fixed
commits:
  - fix(terrain): retain area map detail on distant meshes
---
**Terrain area maps keep their boundaries and texture detail on distant meshes.** Authored colour and occlusion maps stay aligned to their rectangle when the camera rebases a large world.
