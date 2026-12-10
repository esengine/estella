---
section: Fixed
commits:
  - fix(terrain): redraw after terrain material layer changes
---
**Terrain material layers update while the camera is still.** Removing the last texture layer shows the planet's base colours immediately, and newly loaded terrain layers request a frame when they are ready.
