---
section: Changed
commits:
  - perf(render): reuse material program selection during mesh collection
---
**Meshes can reuse material program selection while a view is collected.** The renderer shares the lookup across meshes using the same material and shader features. Material changes are picked up on the next collection.
