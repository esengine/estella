---
section: Fixed
commits:
  - fix(render): preserve thin ridges in unoccluded volumetric fog
---
**Thin ridges keep their contrast in unoccluded volumetric fog.** Fog light uses each pixel's surface depth, keeping a narrow ridge distinct from the brighter fog on the slope behind it.
