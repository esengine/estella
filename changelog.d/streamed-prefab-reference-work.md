---
section: Changed
commits:
  - perf(world): reuse reference lists across streamed prefab instances
---
**Streamed worlds with repeated prefabs take less time to partition.** Instances that share an expanded prefab reuse its extracted references, and each instance still checks those references against its own cell.
