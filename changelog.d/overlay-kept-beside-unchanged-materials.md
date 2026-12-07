---
section: Fixed
commits:
  - "fix(render): a canvas of the screen overlay is kept when a material is set to what it holds or a texture is written whole"
---
**A screen canvas that did not change is kept from the frame before, where a game's ordinary frame had every canvas built again.** The overlay keeps what it drew of each root canvas while nothing on it changed and nothing every canvas shares did, and two of those shared things moved every frame without anything changing: a material counted as changed whenever a param was set, though set to the value it held (a game setting a uniform each frame from a camera that has not moved), and a texture written whole counted as a texture given a new size (a picture a game draws into every frame). A param set to what it holds no longer moves a material's revision, and only a texture that was owed its storage counts as a new shape. `render.overlay.inputs` says which shared input moved when no canvas was kept: 1 the materials, 2 a texture's size or format, 4 a texture's metadata, 8 the meshes, 16 anything else.
