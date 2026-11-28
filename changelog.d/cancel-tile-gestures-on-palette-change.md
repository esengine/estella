---
section: Fixed
commits:
  - fix(editor): cancel tile gestures when their palette changes
---
**An in-progress tile gesture stops when its palette changes.** The editor rolls back live brush strokes and discards pending shape previews if the tile ID ranges refresh or the gesture's layer changes.
