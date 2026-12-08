---
section: Fixed
commits:
  - fix(render): blend overlapping directional shadow cascades
---
**Directional shadow cascades blend across their shared edges.** Long shadows transition smoothly as the camera moves between shadow maps of different resolutions.
