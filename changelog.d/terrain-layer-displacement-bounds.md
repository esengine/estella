---
section: Fixed
commits:
  - fix(render): include terrain layer displacement in culling bounds
---
**Terrain stays visible when its material moves it into the camera view.** Layered terrain pages now reserve space for the height their surface layers add or subtract, preventing patches from disappearing near a camera's clipping planes.
