---
section: Fixed
commits:
  - fix(editor): apply scene codec data when pasting or resetting component values
  - fix(tilemap): clear painted chunks on component reset
---
**Pasting and resetting tile layer values updates the live viewport.** Paste Values replaces the painted cells and tilesets. Reset to Defaults clears them. Undo and redo restore the same layer data in the scene and the viewport.
