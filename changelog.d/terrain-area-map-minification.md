---
section: Fixed
commits:
  - fix(terrain): use the pixel footprint for area maps
---
**Distant terrain retains stable colour and shading from area maps.** Terrain colour and occlusion maps select their mip level from the same projected footprint on live and baked ground, reducing aliasing where map details are smaller than a pixel.
