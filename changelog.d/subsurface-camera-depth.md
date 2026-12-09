---
section: Fixed
commits:
  - fix(render): keep subsurface scattering on the visible surface
---
**Subsurface scattering keeps colour on the surface it came from.** Its blur matches each colour sample with scene depth, preserves unmarked pixel coverage, and keeps logarithmic depth available for distant terrain and water.
