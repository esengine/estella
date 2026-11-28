---
section: Fixed
commits:
  - fix(editor): undo tile replacements on unloaded layers
---
**Undo and redo work for tile replacements even while a layer is unloaded.** The scene records the restored tiles so they persist when you save or reload the layer.
