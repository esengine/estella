---
section: Changed
commits:
  - perf(render): reuse mesh shader readiness checks during collection
---
**Scenes with many meshes spend less CPU time checking asynchronously compiled shaders.** Meshes sharing a program can reuse its readiness check during collection. A later collection picks up the linked program and switches from preview shading.
