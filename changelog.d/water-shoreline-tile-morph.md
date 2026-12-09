---
section: Fixed
commits:
  - fix(water): keep shoreline tiles at their selected detail
---
**Rivers keep a continuous surface beside their banks.** Tiles kept at fine detail to follow the shoreline or a zone boundary retain their vertex positions and wave sampling, eliminating thin inverted strips when viewed from above.
