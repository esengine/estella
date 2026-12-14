---
section: Fixed
commits:
  - fix(gameplay): isolate camera drags by press and world
---
**Touching the screen to orbit a third-person camera no longer snaps the view.** Each camera measures the first movement from the press position and keeps its own history across worlds. Drags started on a panel that blocks controller input stay with that panel until release in both first-person and third-person views.
