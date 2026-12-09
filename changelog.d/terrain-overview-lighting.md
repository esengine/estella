---
section: Fixed
commits:
  - fix(terrain): align lighting with the overview transition
---
**Terrain lighting blends across the overview boundary.** The live terrain shader follows the same transition as the mesh, and baked surfaces fade to live shading in that band.
