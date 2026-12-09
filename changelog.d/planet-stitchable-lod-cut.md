---
section: Fixed
commits:
  - fix(planet): keep small-atlas terrain edges stitchable
---
**Planet terrain keeps shared edges aligned under tight atlas budgets.** If adjacent patches have too large a difference in detail for their grids to line up, the planet merges the affected fine patches into a parent that can share the coarse patch's edge. This also applies to the fallback terrain drawn while pages load.
