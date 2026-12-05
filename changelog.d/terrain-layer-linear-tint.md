---
section: Fixed
commits:
  - "fix(terrain): apply layer tint in linear light"
---
**Terrain layers render dark tints more accurately.** Textured and solid-color layers apply the tint in linear light before packing sRGB color.
