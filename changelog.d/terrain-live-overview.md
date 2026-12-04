---
section: Fixed
commits:
  - fix(terrain): reload overview images when terrain assets change
---
**Tiled terrain updates its distant surface when the overview images change.** The new height and paint data also refresh pages using the overview as a temporary fallback. An asset reload preserves unsaved terrain edits.
