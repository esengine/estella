---
section: Fixed
commits:
  - fix(render): keep resolved reflections on their own surface
---
**Screen-space reflections retain their colour across surface boundaries.** The resolve pass checks where each traced ray started before blending its colour, and uses the receiving surface's roughness to size the filter.
