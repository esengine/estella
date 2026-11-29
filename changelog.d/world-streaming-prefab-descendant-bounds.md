---
section: Fixed
commits:
  - fix(world): include prefab descendants in streamed cell bounds
---
**Play and exported worlds start streaming cells near distant prefab children.** Cell bounds include the effective prefab subtree after instance edits, including child position overrides, additions and removals. The subtree stays in its root's cell.
