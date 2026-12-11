---
section: Fixed
commits:
  - fix(render): preserve direct sunlight just above the horizon
---
**The sun stays visible down to the true horizon near sea level.** The atmosphere shader retains very small camera altitudes when testing the path of sunlight, so it no longer clips the lower edge of the sun early.
