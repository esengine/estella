---
section: Fixed
commits:
  - fix(terrain): keep the ground visible when adding or removing its last layer
---
**Terrain stays visible when you add its first texture layer or remove its last one.** The old surface stays on screen until the replacement covers the current view.
