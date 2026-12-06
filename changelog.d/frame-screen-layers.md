---
section: Changed
commits:
  - fix(render): darken only indirect light with screen-space occlusion, read from a screen-layer array
---
**Lit sprites merge across all eight texture slots, and lit materials have a texture more to spend.** The 2D shadow mask and the light-shape mask were two textures in every lit shader and kept two of a sprite batch's eight slots in a scene with 2D shadows. They are now layers of one array, read on a frame-texture unit of its own, so 2D lit batches merge as unlit ones do, and the heaviest built-in shaders (ground blend, terrain, water) read 14 of the 16 textures every device gives a fragment stage instead of 15. On WebGPU a shader now declares only the batch textures it reads, which had taken a lit Model material to 17.
