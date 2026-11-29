---
section: Fixed
commits:
  - fix(viewport): keep absolute UI moves stable between layout passes
  - fix(editor): keep fast UI drags from overshooting
---
**Fast drags of absolute UI nodes follow the pointer without accumulating extra movement.** Each update uses the position and insets captured for the same gesture. Dragging back to the starting position restores the original insets and leaves no undo step.
