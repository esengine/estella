---
section: Fixed
commits:
  - fix(terrain): keep resident detail while coarser pages load
---
**Terrain keeps already visible detail as the camera pulls away.** Flat terrain and planets can retain resident fine patches while their coarser replacement loads, with an atlas slot reserved for streaming to continue.
