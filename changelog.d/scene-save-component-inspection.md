---
section: Changed
commits:
  - perf(ecs): reuse decoded builtin component lists during batch inspection
---
**Large scenes with repeated component layouts save faster.** Batch inspection reuses the decoded built-in component lists across sprites, meshes, and other entities that share the same layout.
