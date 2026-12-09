---
section: Fixed
commits:
  - fix(camera): frame rigs using their own render viewport
---
**Camera rigs frame the view they actually render.** Split-screen cameras respect level bounds, and cameras rendering to textures frame targets using the texture's dimensions.
