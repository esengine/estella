---
section: Fixed
commits:
  - fix(terrain): cover large worlds with coarser root patches
---
**Keep large terrains visible with fine cell sizes.** Finite terrain uses root patches large enough for the authored area, and endless terrain can reach its configured draw distance without exhausting the height-page atlas.
