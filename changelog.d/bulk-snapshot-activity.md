---
section: Changed
commits:
  - perf(inspect): read inactive snapshot entities in bulk
---
**Play and device inspection read activity faster in large scenes.** The inspector receives the effective inactive entity list in one bulk read while keeping the same scene and hierarchy activity rules.
