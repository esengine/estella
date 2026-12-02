---
section: Changed
commits:
  - perf(render): reuse the ordered view of moving shadow casters
---
**Moving shadow casters take less CPU time to collect in largely static scenes.** The renderer reuses the ordered list of active moving meshes across shadow views.
