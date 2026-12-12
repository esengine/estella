---
section: Fixed
commits:
  - "fix(tilemap): a selection that is not a layer is moved and turned in tilemap mode - with the mode pinned and a paint tool still chosen, the tool took every click, so a prop's gizmo showed and could not be dragged"
---
**Props over a tilemap can be moved and rotated in tilemap mode.** With tilemap mode on and a paint tool chosen, selecting
something that is not a layer (a rock, a tree) showed its gizmo, but the paint tool took every drag, so it could be neither
moved nor turned. The paint tool now waits until a layer is selected again.
