---
section: Changed
commits:
  - perf(world): reuse prefab partitions across root placement overrides
---
**Streamed worlds with many placed copies of a prefab partition faster.** Moving, rotating or scaling an instance root reuses its prefab subtree within the cut. Each copy keeps its own bounds, and child edits and entity links are still evaluated for the instance they belong to.
