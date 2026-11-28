---
section: Fixed
commits:
  - fix(prefab): isolate legacy migration and normalize nested override ids
---
**Legacy prefab migration preserves the original document.** Component data, metadata, and overrides in a migrated copy can be edited independently. Numeric override targets in nested prefabs resolve even when the outer file already uses string IDs.
