---
section: Changed
commits:
  - perf(render): reuse instance records when placement groups translate
---
**Moving a mesh placement group takes less CPU time.** When the group only translates, the renderer updates positions and bounds in its existing instance records and reuses the basis, tint and normal data.
