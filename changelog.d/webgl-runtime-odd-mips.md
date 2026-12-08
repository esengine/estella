---
section: Fixed
commits:
  - fix(render): preserve odd-sized image edges in GLES mipmaps
---
**Runtime mipmaps retain image edges in WebGL and GLES.** Full RGB and RGBA byte-image uploads for 2D textures now generate odd-sized mip chains from the whole source image. Distant terrain shadows and other data maps keep their edge samples on mini-game targets.
