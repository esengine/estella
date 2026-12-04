---
section: Fixed
commits:
  - fix(terrain): restore evicted tiles before applying undo
  - fix(terrain): wait for tiled undo before saving in the editor
---
**Undo and redo on tiled terrain restore detail and overview together.** If tiles need to load again, the editor waits for the restore before saving, so the height and paint files contain the same edit as the overview.
