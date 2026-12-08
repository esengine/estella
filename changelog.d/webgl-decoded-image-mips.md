---
section: Fixed
commits:
  - fix(texture): use engine mip generation for odd-sized WebGL images
---
**Browser and editor previews keep image-edge colours in generated mipmaps.** Uncompressed non-power-of-two images with mipmaps use the same full-footprint mip generator as packaged WebGL games.
