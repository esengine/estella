---
section: Fixed
commits:
  - fix(terrain): share baked surfaces across camera projections
---
**Perspective and orthographic cameras can share one terrain surface atlas.** Each page is baked for the nearest view and carries its projection, so both cameras can reuse suitable pages while incompatible views draw the live material.
