---
section: Fixed
commits:
  - fix(prefab): preserve overrides on renamed components
---
**Older prefab overrides apply after component renames.** Component edits, removals, and entity references keep working when an older scene or prefab uses a previous name for a component.
