---
section: Fixed
commits:
  - fix(scene): share scene codec restoration with the editor
  - fix(editor): restore painted tile layers through the scene codec
---
**Restoring a tile layer brings back its painted cells and tilesets.** The editor imports the saved layer data when adding a component, undoing its removal, or streaming the entity back into the viewport.
