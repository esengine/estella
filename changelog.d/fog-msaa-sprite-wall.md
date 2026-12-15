---
section: Fixed
commits:
  - fix(render): reject blended fog depth matches at multisampled silhouettes
---
**Translucent sprites beside a similarly coloured wall keep their edge in fog on WebGL2.** When the hardware resolves a clear depth sample, the renderer now checks whether the pixel opacity is consistent with multisample coverage before taking a depth from nearby geometry.
