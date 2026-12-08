---
section: Changed
commits:
  - perf(render): specialize common GLES mip filter footprints
---
**WebGL and GLES generate mip levels faster for large textures.** Fixed-size filters accelerate the common two-by-two and three-by-three source footprints while preserving edge coverage, sRGB colour and alpha.
