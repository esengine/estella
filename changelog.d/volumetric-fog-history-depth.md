---
section: Fixed
commits:
  - fix(render): separate fog history across nearby surfaces
---
**Volumetric fog updates immediately when a nearby surface moves out of view.** Each history sample is matched against the surface's reprojected depth before its colour contributes to the current frame.
