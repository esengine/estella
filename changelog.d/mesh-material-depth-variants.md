---
section: Changed
commits:
  - perf(render): reuse material depth variants during mesh collection
---
**Meshes reuse material depth variant lookups.** Meshes sharing a material and vertex layout reuse the shader selection for cutout depth prepasses and material-driven shadow passes during each collection.
