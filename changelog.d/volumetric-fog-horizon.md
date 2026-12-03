---
section: Fixed
commits:
  - fix(render): keep volumetric fog on its side of the horizon
---
**Volumetric fog stays consistent along distant silhouettes.** The renderer filters sky and surface samples separately and computes fog for thin geometry that the half-resolution pass misses.
