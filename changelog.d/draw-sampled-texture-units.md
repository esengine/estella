---
section: Changed
commits:
  - perf(render): use shader texture masks during draw submission
---
**Draw submission uses the shader's texture-unit mask.** The renderer visits only the texture units the bound shader uses. WebGPU derives that mask from the same declarations that define its bind-group layout.
