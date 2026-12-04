---
section: Fixed
commits:
  - "fix(render): keep auto exposure stable across render resolutions"
---
**Auto Exposure meters the same areas as render resolution changes.** Bright windows or strips of sky no longer dominate the average just because a higher resolution places them on the sampling grid.
