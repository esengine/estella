---
section: Fixed
commits:
  - fix(ui): align world-space hit tests after rebasing
---
**World-space controls respond where they are drawn, even far from the world origin.** Pointer hits and editor picks keep the position of small controls and their masks when a large scene rebases the camera.
