---
section: Fixed
commits:
  - fix(render): shadow planet terrain below its spherical horizon
---
**Planet terrain respects its own horizon.** The solid planet blocks directional light below the geometric horizon. Local elevation lets high slopes remain sunlit after lower ground has entered shadow.
