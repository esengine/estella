---
section: Changed
commits:
  - perf(render): reduce CPU time for full-coverage GLES mipmaps
---
**Non-power-of-two textures load faster on WebGL and GLES.** Runtime mip generation reuses each row and column's coverage weights and uses sRGB lookup tables with exact byte-rounding thresholds.
