---
section: Fixed
commits:
  - fix(terrain): preserve parent-relative placement in rebased worlds
---
**Parented terrain retains small local offsets in large worlds.** Visible terrain, height queries, raycasts and terrain collision placement use the same world origin when render-origin rebasing is enabled.
