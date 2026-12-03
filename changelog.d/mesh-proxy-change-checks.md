---
section: Changed
commits:
  - perf(render): skip unchanged mesh proxy stamp lookups
---
**Mesh collection skips per-object change checks when the relevant component pool has stayed unchanged.** Mesh, instance and transform edits still refresh their retained draw data.
