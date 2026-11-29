---
section: Fixed
commits:
  - fix(ui): refresh cached pointer hits when the projection changes
---
**Stationary pointers update their hover target when the camera view changes.** Overlapping sprites and meshes follow the current ray even when the pointer stays at the same screen position.
