---
section: Fixed
commits:
  - fix(world): detach orphaned prefab attachments in streamed documents
---
**Streamed cells load attachments whose prefab host was deleted.** The partitioner writes these entities as roots and clears their obsolete member addresses from the generated cell.
