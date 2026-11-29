---
section: Fixed
commits:
  - fix(ui): resolve shallow pointer rays within camera depth
---
**UI pointer positions stay accurate at shallow viewing angles.** World and overlay input use the same ray-plane intersection as editor picking and honor the camera's depth limits.
