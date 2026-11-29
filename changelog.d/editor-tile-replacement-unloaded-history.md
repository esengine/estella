---
section: Fixed
commits:
  - fix(tilemap): preserve replacement history while the grid is unloaded
  - fix(editor): preserve saved tiles when undoing an unloaded replacement
---
**Undo and redo preserve tile data while a grid is unloaded.** Replacement history restores the scene snapshot even if the entity still has a runtime binding, so saving and reopening the scene keeps the intended tiles.
