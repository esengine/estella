---
section: Changed
commits:
  - perf(ecs): synchronize same-parent hierarchy edits once
---
**Reorder wide sibling lists faster.** The engine synchronizes a parent's child list once when a child moves within that list. It still repairs stale entries and records the change for readers.
