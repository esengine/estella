---
section: Fixed
commits:
  - fix(render): reject occluded object motion in temporal effects
---
**Hidden moving meshes no longer smear stationary foreground edges when both surfaces have similar depth values.** Motion blur, temporal antialiasing, and temporal upscaling now share a depth check that matches the precision of the scene depth buffer.
