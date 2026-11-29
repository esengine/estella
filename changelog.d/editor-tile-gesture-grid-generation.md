---
section: Fixed
commits:
  - fix(tilemap): cancel active edit gestures when a grid is replaced
  - fix(editor): keep tile gestures bound to their original grid
---
**Tile gestures stop when their grid is replaced.** A brush stroke, shape, or move started on an old grid is discarded before it can affect the replacement.
