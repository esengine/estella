---
section: Changed
commits:
  - perf(world): reuse prefab member indexes when cutting attachments
---
**Streamed scenes with repeated prefab attachments take less time to partition.** Instances that share an expanded prefab reuse its member address lookup, and each instance still resolves its own attachments and bounds.
