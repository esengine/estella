---
section: Fixed
commits:
  - fix(render): preserve sky coverage during colour grading
---
**Colour grading respects scene coverage before the sky is composited.** Black-level and contrast adjustments preserve the brightness of the sky and avoid bright fringes around antialiased geometry.
