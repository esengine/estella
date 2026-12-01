---
section: Changed
commits:
  - perf(render): skip absent probe work during mesh collection
---
**Mesh collection skips probe work when the scene has no probes.** A view detects irradiance volumes and reflection probes once before walking its meshes, reducing CPU work when lit meshes use the scene's environment lighting.
