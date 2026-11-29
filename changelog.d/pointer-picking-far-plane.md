---
section: Fixed
commits:
  - fix(ui): clip pointer rays to the rendered depth range
---
**Pointer picks respect the camera’s far clipping plane.** Sprites and meshes outside the drawn depth range no longer capture pointer input.
