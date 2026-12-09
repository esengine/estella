---
section: Fixed
commits:
  - fix(render): preserve depth-tested sprites at wide camera ranges
---
**Depth-tested sprites remain visible in wide perspective views.** Sprites and meshes share the same raster clipping rules when a camera uses logarithmic depth.
