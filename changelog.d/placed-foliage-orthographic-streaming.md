---
section: Fixed
commits:
  - fix(foliage): anchor placed plants to the orthographic ground view
---
**Hand-placed vegetation stays loaded when an orthographic camera pulls back without changing its view of the ground.** The near meshes and distant proxies both follow the camera's clipped ground anchor.
