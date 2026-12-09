---
section: Changed
commits:
  - perf(render): skip packing unchanged material uniforms
---
**Repeated material updates allocate less temporary data.** Numeric parameters already held by the renderer are compared before packing, reducing CPU work when terrain and other systems submit the same values each frame.
