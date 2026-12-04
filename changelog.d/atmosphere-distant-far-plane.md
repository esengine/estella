---
section: Fixed
commits:
  - fix(render): preserve atmospheric rays at distant far planes
---
**Skies, clouds and height fog remain visible with distant clipping planes.** Large-world perspective cameras keep the correct sky direction even when the far point rounds to infinity.
