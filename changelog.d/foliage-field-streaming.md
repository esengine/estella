---
section: Fixed
commits:
  - fix(foliage): share the frame budget between fields of different scales
---
**Distant forests appear sooner when a dense meadow is loading.** After nearby cells are ready, foliage fields take turns starting more cells each frame. Tree placement and grass height sampling now respect the main thread’s time budget even on devices with background workers.
