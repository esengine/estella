---
section: Changed
commits:
  - perf(render): evaluate sky visibility only where probes bake it
---
**Outdoor reflections skip unnecessary sky occlusion work.** Surfaces without baked sky visibility use the open sky directly. Surfaces with a bake read visibility from their assigned probe or probe grid.
