---
section: Fixed
commits:
  - fix(camera): preserve the far face of large perspective frustums
---
**The editor's camera frustum shows the authored far plane at large distances.** Perspective frustum corners use the camera's clip distances and view rays, so the far face stays visible even when the projection matrix rounds it to infinity.
