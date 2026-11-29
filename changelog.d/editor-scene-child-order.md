---
section: Fixed
commits:
  - fix(editor): save sibling order after outliner moves
---
**Keep outliner order after saving and reopening a scene.** Reordering or reparenting updates the saved child list used by UI layout and child lookup. Undo and redo of a reorder also carry through to the saved scene.
