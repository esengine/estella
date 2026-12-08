---
section: Fixed
commits:
  - fix(render): integrate transmission across thick sky scattering steps
---
**Dense horizons keep their brightness at lower sky quality.** Sky rendering and baked environment lighting account for the light scattered through the full length of each step, so coarse sampling preserves more of the horizon's colour.
