---
section: Fixed
commits:
  - fix(scene): keep child order through batch delete and undo
---
**Deleting and undoing a selection preserves sibling order.** The editor rebuilds affected child lists from parent links, and it removes or restores selected rows in a single pass so large selections take less time.
