---
section: Changed
commits:
  - perf(foliage): write grass directly into packed mesh buffers
---
**Grass meshes build with less temporary memory.** Grass now writes its vertices and triangles into the final mesh buffers as it grows, reducing build time for shorelines, terrain edges and shared GPU grass patches.
