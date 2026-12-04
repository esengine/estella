---
section: Fixed
commits:
  - fix(render): reject stale staged cloud shadows
---
**Cloud shadows respond immediately to weather changes while the camera moves.** A shadow map prepared before a change is refreshed before it can replace the current map.
