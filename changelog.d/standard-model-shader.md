---
section: Changed
commits:
  - perf(render): specialize standard model materials
---
**Standard 3D model materials use a lighter lighting program.** Meshes reuse their general program while the lighter program compiles, and live edits that enable material extensions use the general program as soon as they are drawn.
