---
section: Fixed
commits:
  - fix(terrain): preserve the coarsest terrain and planet mesh detail
---
**Distant terrain and planet patches retain the detail of their coarsest mesh.** The outer level keeps its own vertex grid when the camera moves farther away.
