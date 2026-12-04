---
section: Fixed
commits:
  - fix(render): sample scene depth correctly after temporal upscaling
---
**Distance fog follows the scene after temporal upscaling.** When upscaling runs before distance fog, distant objects now receive the correct haze across the entire frame.
