---
section: Fixed
commits:
  - fix(render): filter planetary ocean highlights across pixels
---
**Sun reflections on planetary oceans stay steadier at low render resolutions.** Planet Sea filters narrow highlights across the range of reflected directions in a pixel, accounting for camera perspective and the changing surface normal.
