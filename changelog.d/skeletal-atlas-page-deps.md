---
section: Fixed
commits:
  - fix(assets): align skeletal atlas dependencies with runtime page paths
---
**2D skeletal atlases package the image their runtime loads.** Relative Spine and DragonBones page paths resolve from the atlas directory. DragonBones region names no longer cause unrelated textures to be included in the export.
