---
section: Fixed
commits:
  - fix(ui): rebuild retained layout links safely across canvases
---
**Controls can move between canvases without interrupting layout.** Both canvases update after a control moves, including through a scene group. Layout also reuses the parent indices from its hierarchy walk, reducing CPU time when UI sizes and styles change.
