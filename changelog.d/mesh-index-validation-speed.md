---
section: Changed
commits:
  - perf(assets): validate mesh indices in triangle groups
---
**Large mesh files spend less time checking triangle indices.** The reader and writer check three indices at a time and still identify the first invalid index when a triangle refers outside the mesh.
