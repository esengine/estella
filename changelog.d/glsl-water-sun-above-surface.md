---
section: Changed
commits:
  - perf(render): skip GLSL caustic preparation above water
---
**Terrain and other 3D surfaces above water spend less time preparing the sun's lighting on WebGL2.** The renderer skips the underwater caustic path above the highest wave.
