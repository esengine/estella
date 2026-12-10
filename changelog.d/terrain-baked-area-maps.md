---
section: Fixed
commits:
  - fix(terrain): preserve area map edges on baked ground
---
**Terrain colour and occlusion maps keep the same edges with virtual textures enabled.** The maps are sampled at the frame's resolution, so changing their texture pixels or component settings updates the ground without rebaking its material layers.
