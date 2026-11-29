---
section: Changed
commits:
  - perf(viewport): share bounds scratch across selected meshes
  - perf(ecs): support draw offsets in batched mesh bounds reads
---
**Large mesh selections use less CPU time in the viewport.** Selection brackets share one temporary mesh-bounds buffer and follow the same parallax offset as the wireframe and normals.
