---
section: Fixed
commits:
  - fix(terrain): preserve projected normal strength on slopes
---
**Normal maps no longer overstate relief on steep terrain and planet slopes.** Each texture axis contributes in proportion to how much of it lies along the surface.
