---
section: Fixed
commits:
  - fix(terrain): keep the scheduled distance for surface bakes
---
**Terrain texture scale stays consistent while surface pages bake.** Queued pages keep their original level-of-detail distance if the active terrain range changes before they are drawn.
