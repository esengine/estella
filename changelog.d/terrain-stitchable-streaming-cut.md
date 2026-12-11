---
section: Fixed
commits:
  - fix(terrain): keep stitchable ground while edge pages stream
---
**Terrain keeps the previous connected surface while it loads patches needed for a level-of-detail seam.** The new view streams its own pages and takes over once its neighbours can share their edges.
