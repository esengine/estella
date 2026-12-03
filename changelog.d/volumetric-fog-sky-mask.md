---
section: Changed
commits:
  - perf(render): reuse sky classification in volumetric fog
---
**Volumetric fog reuses the sky classification from its lighting pass.** The composite reads depth only for surface samples, while preserving fog at distant silhouettes.
