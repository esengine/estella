---
section: Fixed
commits:
  - perf(editor): reuse world partitions between residency changes
---
**World cell actions stay available while loading and unloading cells.** Residency changes and edits to unrelated fields, such as a sprite's tint, reuse the current partition. Placement edits and entity reference changes still recompute it.
