---
section: Changed
commits:
  - perf(terrain): pack constant layer textures without per-texel work
---
**Terrain materials with missing textures or flat normals pack faster.** Planar and planetary terrain reuse the same constant texels for fallback colours, masks and normals when building their texture arrays.
