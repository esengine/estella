---
section: Changed
commits:
  - perf(render): reuse caustic receiver material checks
---
**Water caustics spend less CPU time checking shared materials.** Each receiver pass reuses the material's refraction and vertex deformation rules across the meshes that use it.
