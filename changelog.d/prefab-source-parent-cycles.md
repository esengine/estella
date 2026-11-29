---
section: Fixed
commits:
  - fix(prefab): validate source hierarchies before projecting roots
---
**Prefab source cycles are reported before scene loading or world partitioning drops the affected children.** Deferred pages and ordinary instances use the same parent hierarchy check.
