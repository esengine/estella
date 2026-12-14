---
section: Fixed
commits:
  - fix(gameplay): share sprint state and stop charging swimmers
---
**Swimming no longer drains sprint stamina or widens the third-person camera.** HUDs can use `thirdPersonSprintState(world, entity)` to distinguish an active sprint from an idle controller, exhaustion or an unavailable sprint.
