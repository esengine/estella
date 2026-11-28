---
section: Fixed
commits:
  - fix(editor): discard tile strokes when their layer is replaced
---
**Replacing a tilemap layer discards its unfinished brush stroke.** Continuing, committing or cancelling the old stroke no longer writes into the replacement layer.
