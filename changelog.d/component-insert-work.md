---
section: Changed
commits:
  - perf(ecs): reduce work when inserting built-in components
---
**Reduce component setup work in scenes.** Built-in inserts skip empty field snapshots and reuse the filtered fields when completing defaults. The scene loader resolves each component definition once for entity reference binding and import.
