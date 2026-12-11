---
section: Fixed
commits:
  - fix(terrain): filter narrow highlights across perspective pixels
---
**Glossy terrain highlights stay steadier as the camera moves.** The terrain shaders account for the viewing directions a pixel covers, so a small sun reflection fades smoothly as it crosses pixel boundaries.
