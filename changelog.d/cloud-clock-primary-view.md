---
section: Fixed
commits:
  - fix(render): drive the shared cloud clock from the main view
---

**Secondary cameras no longer change the scene's cloud wind.** The first scene camera supplies the shared cloud motion. A standalone editor view supplies it when no scene camera is active.
