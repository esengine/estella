---
section: Fixed
commits:
  - fix(editor): suspend tile painting while atlas ranges change
  - fix(editor): ship tile paint atlas refresh guard
---
**Tile painting waits for atlas-derived tile ranges to finish updating.** Interrupted strokes roll back, and the active brush keeps the same tiles and flip flags when later tilesets move to new IDs.
