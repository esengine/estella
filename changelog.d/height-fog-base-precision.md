---
section: Fixed
commits:
  - fix(render): keep height fog anchored at large world altitudes
---
**Height fog keeps the authored altitude in rebased worlds.** Analytic and volumetric fog retain fine altitude offsets above the fog base, so distant silhouettes keep their intended contrast.
