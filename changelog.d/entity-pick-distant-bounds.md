---
section: Fixed
commits:
  - fix(ecs): keep distant mesh picks within their side bounds
---
**Distant objects retain precise picking edges.** Rotated and sheared bounds now account for rounding on each side separately, so extra view depth does not widen their selectable area.
