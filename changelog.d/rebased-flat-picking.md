---
section: Fixed
commits:
  - fix(render): align flat drawing picks after rebasing
---
**Sprite and shape selection follows the visible artwork at large coordinates.** Picking keeps small parent-relative offsets while respecting sprite pivots, transformed bounds and Y-sorted layers.
