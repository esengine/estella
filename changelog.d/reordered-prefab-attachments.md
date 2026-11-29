---
section: Fixed
commits:
  - fix(editor): preserve prefab attachment links through reorder history
---
**Dragging an entity out of a prefab leaves a valid scene.** Reordering it under a different parent clears the old prefab member address. Undo restores the original attachment, including an address for a temporarily missing member.
