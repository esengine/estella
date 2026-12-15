---
section: Changed
commits:
  - perf(render): share the sky scattering loop across horizon paths
---
**The atmosphere shader compiles faster on Windows with ANGLE.** Sky and ground rays share the scattering code, and consecutive samples reuse their common endpoint. The transition to orbit still blends both rays below the horizon.
