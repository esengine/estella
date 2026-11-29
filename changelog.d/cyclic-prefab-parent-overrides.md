---
section: Fixed
commits:
  - fix(world): reject cyclic prefab instance parent overrides
---
**World partitioning rejects prefab overrides that create parent cycles.** Streamed and persistent instances use the same hierarchy check as runtime instantiation, and diagnostics identify the affected prefab members.
