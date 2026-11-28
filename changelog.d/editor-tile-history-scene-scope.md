---
section: Fixed
commits:
  - fix(editor): keep tile history scoped to its authoring scene
---
**Tile painting and tileset history stay with the scene they edited.** Old history cannot overwrite tiles in a different scene or recreate a missing tilemap layer. Undo and redo still follow the layer after a preview rebuild.
