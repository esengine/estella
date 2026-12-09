---
section: Fixed
commits:
  - fix(planet): preserve shallow surface heights near large planets
---
**Shallow terrain on large planets keeps its height.** Near the surface, small rises render above lower objects, and collision tiles no longer turn float rounding into bumps on a smooth surface.
