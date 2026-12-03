---
section: Changed
commits:
  - perf(planet): speed up terrain page normal encoding
---
**Planet terrain pages encode normals faster.** The page builders use the same normal calculation in the game and in the planning worker, with a scaled length calculation for extreme world scales.
