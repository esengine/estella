---
section: Fixed
commits:
  - fix(render): keep cloud shadow sampling stable across atlas updates
---
**Cloud shadows stay steady as the camera moves.** The shadow atlas and its staging texture now sample the same world-space rays, so switching between them leaves stationary cloud patterns in place.
