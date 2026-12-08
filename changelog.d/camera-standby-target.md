---
section: Fixed
commits:
  - fix(camera): honor explicit standby camera targets
---
**Camera cuts and timeline shots can select standby cameras.** A camera left inactive in the scene can be selected explicitly without enabling its independent render pass.
