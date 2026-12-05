---
section: Fixed
commits:
  - fix(render): reject stale reflections on newly visible surfaces
---
**Newly revealed surfaces pick up the right screen-space reflection.** When a foreground object moves away, its old reflection no longer trails across the surface it was hiding.
