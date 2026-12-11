---
section: Fixed
commits:
  - fix(terrain): keep published ground during map reloads
---
**Terrain stays visible and usable during image reloads.** Changes to the source images of a loaded heightfield keep its existing ground and paint until the replacement maps are readable.
