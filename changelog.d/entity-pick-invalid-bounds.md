---
section: Fixed
commits:
  - fix(picking): skip invalid entity bounds during ray tests
---
**Invalid bounds no longer intercept a click meant for another object.** Picking rejects non-finite bounds and still tests valid objects behind them, including when the ray is parallel to the invalid side.
