---
section: Fixed
commits:
  - fix(terrain): preserve tiled textures on distant meshes
---
**Terrain materials retain texture detail on meshes far from the world origin.** Near and wide tile patterns follow the texture's repeat, mirror or clamp sampler as the camera rebases the world.
