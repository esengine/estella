---
section: Changed
commits:
  - perf(editor): prepare only meshes drawn by the viewport overlay
---
**Scene-wide wireframe opens faster in large 3D scenes.** The viewport checks its line budget before preparing mesh instances and keeps geometry buffers only for overlays it draws.
