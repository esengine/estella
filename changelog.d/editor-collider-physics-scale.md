---
section: Fixed
commits:
  - fix(editor): use the runtime physics scale for collider handles
  - fix(physics): expose the shared scene scale to editor hosts
---
**Editor collider handles use the same scene scale as the game.** If the first Canvas has an invalid pixels-per-unit value, the viewport and runtime both use the next valid Canvas or the standard default.
