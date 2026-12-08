---
section: Fixed
commits:
  - fix(texture): keep source edges in odd-sized mip levels
---
**Generated mip levels and streaming previews retain the edges of odd-sized textures.** Each reduced texel covers its share of the full source image, so detail at the right and bottom edges is preserved in distant materials.
