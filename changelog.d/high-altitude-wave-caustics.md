---
section: Fixed
commits:
  - fix(water): preserve wave caustics at high elevations
---
**Wave caustics still reach shallow receivers at high elevations.** The baked wave surface and its receiver maps share a local height reference, preserving the light patterns cast on the bed.
