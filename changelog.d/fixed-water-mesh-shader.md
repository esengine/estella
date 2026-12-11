---
section: Changed
commits:
  - perf(water): specialize shaders for fixed water meshes
---
**Fixed water meshes can use a lighter shader.** Wilds uses this option for its lake, keeping the reflected sky, refraction, and foam while reducing shader compilation and linking time.
