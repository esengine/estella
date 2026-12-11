---
section: Fixed
commits:
  - fix(terrain): stream shared ground for every active camera
---
**Distant split-screen cameras can see the same endless terrain.** Terrain streams around all active views within its shared atlas budget, and the vertex morph uses the viewpoint of the camera being rendered.
