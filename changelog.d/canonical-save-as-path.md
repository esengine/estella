---
section: Fixed
commits:
  - fix(editor): keep canonical scene paths after saving
---
**Save As keeps the open scene bound to its saved file.** Scene paths use the same form on save and open, so folder moves and recovery snapshots continue to point to the right file.
