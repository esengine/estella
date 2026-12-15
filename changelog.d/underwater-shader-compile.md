---
section: Changed
commits:
  - perf(water): share underwater lighting across sky and surface samples
---
**Underwater scenes compile faster on Windows WebGL2.** The shader now calculates the waterline and lighting once per pixel while preserving separate absorption distances for the sky and submerged geometry.
