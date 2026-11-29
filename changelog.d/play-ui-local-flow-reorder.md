---
section: Fixed
commits:
  - fix(viewport): reorder play UI in its parent layout plane
  - fix(ui): resolve flow slots in parent layout coordinates
---
**Dragging items to reorder them in Play follows the displayed layout.** Rotated, tilted and mirrored containers use the parent's layout coordinates when deciding which sibling slot is under the pointer.
