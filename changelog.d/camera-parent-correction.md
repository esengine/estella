---
section: Fixed
commits:
  - fix(camera): restore camera corrections in the moving parent frame
---
**A moving camera rig returns to its framing after an obstruction clears.** Camera deocclusion preserves small parent-relative offsets in large worlds, and deocclusion and group framing both restore their temporary movement in the camera's parent frame.
