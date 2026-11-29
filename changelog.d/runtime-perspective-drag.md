---
section: Fixed
commits:
  - fix(ui): follow runtime drags at their picked depth
---
**Draggable UI and sprites follow the pointer under a perspective camera.** Drag thresholds use screen pixels, and an active drag ends when the original depth plane is clipped.
