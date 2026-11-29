---
section: Fixed
commits:
  - fix(ui): pick tilted controls on their drawn plane
---
**Tilted UI controls can be selected and clicked where they appear.** Editor selection and game input intersect the rendered plane of parented Canvas controls. Pointer hits on tilted sprites and interaction rectangles use that plane as well, including for depth ordering against meshes.
