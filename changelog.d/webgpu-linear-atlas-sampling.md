---
section: Fixed
commits:
  - fix(render): match WebGPU sampling for textures without mipmaps
---
**WebGPU preserves the edges of linear-filtered atlases and data textures that have no mipmaps.** Like WebGL, it uses ordinary bilinear filtering for those textures and retains anisotropic filtering for mipmapped textures with linear sampling.
