---
section: Fixed
commits:
  - fix(editor): keep terrain strokes with their authoring scene
---
**Terrain brush strokes stay with the ground they started on.** Switching scenes or replacing the ground cancels an in-progress stroke, and terrain save indicators reset when a different document opens.
