---
section: Fixed
commits:
  - fix(terrain): match shared edges between adjacent detail levels
---
**Terrain patches at adjacent detail levels share the same edge.** Shallow views of hills no longer expose thin gaps where a fine patch meets a coarser one that is also morphing.
