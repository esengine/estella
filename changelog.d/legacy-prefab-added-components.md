---
section: Fixed
commits:
  - fix(prefab): preserve legacy components and bindings in instance edits
---
**Older prefab edits preserve their component links when expanded or published.** Added members use current component names, and publishing a legacy joint override to the source or a variant preserves the prefab’s inherited connection.
