---
section: Fixed
commits:
  - fix(play): resolve absolute UI drag updates from one starting layout
  - fix(editor): prevent fast UI drags from overshooting in Play
---
**UI drags in Play Inspect follow the pointer when inputs arrive faster than layout updates.** An absolute widget uses the starting position and insets for that drag, including when the pointer returns to where it started.
