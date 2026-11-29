---
section: Fixed
commits:
  - fix(viewport): drag flow UI in its parent layout coordinates
  - fix(editor): use the correct drop slots for transformed UI
---
**Dragging UI in mirrored or tilted layouts picks the correct slot.** The editor uses the same layout coordinates as Play, so rows and columns follow the visible pointer even when the Canvas is mirrored or viewed in perspective.
