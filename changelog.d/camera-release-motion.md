---
section: Fixed
commits:
  - fix(gameplay): include release motion in camera drags
---
**A quick flick now turns the camera even when it finishes between frames.** First-person touch look and third-person orbit include the final movement on release. Custom controls can use `input.getTouchEnd(point)` to read the matching release position without mistaking cancellation for a completed drag.
