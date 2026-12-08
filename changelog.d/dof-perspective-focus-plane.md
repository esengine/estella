---
section: Fixed
commits:
  - fix(render): keep perspective depth of field on the focal plane
---
**Keep surfaces sharp across the perspective camera’s focal plane.** Manual focus and autofocus now use depth along the camera axis, so a surface at the chosen depth stays sharp near the edges of a wide-angle shot.
