---
section: Fixed
commits:
  - fix(editor): share world cell selection across map and list views
---
**The World map and list share their cell selection.** Deselecting a cell in the list clears its map highlight. When a scene edit removes a cell, the remaining selected cells stay selected and the missing cell does not become selected again when it returns.
