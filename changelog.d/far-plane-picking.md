---
section: Fixed
commits:
  - "fix(ui): keep the pick range as precise as the ray it bounds"
---
**An object exactly on the camera's far plane can be picked again.** The pointer ray's start was held in double
precision and its length in single, so rounding could end the ray just short of the far plane.
