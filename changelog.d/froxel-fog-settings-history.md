---
section: Fixed
commits:
  - fix(render): refresh local light fog when depth slices change
---
**Local light fog updates on the first frame after changing its depth range, slice count, or anisotropy.** Spotlights no longer fade in from fog samples computed with the previous settings.
