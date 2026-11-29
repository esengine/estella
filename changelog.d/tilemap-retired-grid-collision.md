---
section: Fixed
commits:
  - fix(tilemap): retire collision bodies when their grid is gone
---
**Removed or replaced tile grids release their old collision bodies.** A read failure keeps the last known collision only while its grid is still current.
