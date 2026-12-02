---
section: Fixed
commits:
  - fix(render): use defined falloffs in atmospheric shaders
---
**Atmospheric falloffs use defined shader interpolation.** Cloud and fog density, the sky below the horizon, and stars at twilight now follow their intended fade curves across graphics backends.
