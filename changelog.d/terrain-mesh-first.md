---
section: Changed
commits:
  - perf(terrain): defer unused batch shaders for terrain mesh materials
---
**Terrain scenes on WebGL can start with less shader compilation.** The built-in Terrain and Terrain Layers materials now wait until a sprite or preview needs their batch shader before compiling it. Mesh rendering and terrain baking keep their existing shaders.
