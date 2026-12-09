---
section: Fixed
commits:
  - fix(render): preserve distant geometry with underwater lighting
---
**Underwater lighting keeps distant objects visible.** The effect shares the camera's logarithmic depth, preserving distant silhouettes and applying water absorption over the correct distance in wide perspective views.
