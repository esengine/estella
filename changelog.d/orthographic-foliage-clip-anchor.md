---
section: Fixed
commits:
  - fix(foliage): stream ground chunks within the orthographic clip range
---
**Grass stays on visible ground when a shallow orthographic camera rises.** Procedural foliage uses the camera's clip range when it chooses where to stream its ground cells.
