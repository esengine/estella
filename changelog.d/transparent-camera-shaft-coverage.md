---
section: Fixed
commits:
  - fix(render): read light shaft coverage from transparent cameras
---
**Light shafts respect translucent sprites when the camera clears to transparent black.** The effect can use the resolved coverage of 2D and 3D draws even when the camera has no sky effect.
