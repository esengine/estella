---
section: Fixed
commits:
  - fix(render): keep local post-process volumes aligned after rebasing
---
**Local post-process effects follow their volumes at large world coordinates.** The game camera and editor viewport use the volume's precise parent-relative placement, so effects such as colour grading apply where the volume was placed.
