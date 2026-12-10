---
section: Fixed
commits:
  - fix(render): keep snow cover on the authored world snow line
---
**Snow Cover respects the world snow line after the renderer moves its origin.** Surfaces at closely spaced heights retain the correct coverage at large elevations.
