---
section: Fixed
commits:
  - fix(terrain): reuse resident roots when returning to a finer view
---
**Terrain stays visible when the camera returns to an area at a finer detail level.** Cached coarse terrain can cover the area while the finer pages load, even when the camera last drew a different area.
