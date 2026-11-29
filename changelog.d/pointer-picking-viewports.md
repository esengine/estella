---
section: Fixed
commits:
  - fix(ui): restrict pointer picking to drawn viewports
---
**Pointer picking respects the active camera and screen overlay viewports.** Sprites and meshes no longer capture clicks in letterbox bars or when there is no active camera. Screen controls still work inside their own viewport.
