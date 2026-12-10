---
section: Fixed
commits:
  - fix(terrain): use each perspective camera for planet texture detail
---
**Planet textures use each perspective camera's distance.** In split-screen and secondary views, distant ground now blends into the wider texture repeat even when the main camera is close to the surface.
