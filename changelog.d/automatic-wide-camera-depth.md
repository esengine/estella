---
section: Fixed
commits:
  - fix(render): select precise depth for compatible wide perspective views
---
**Distant geometry survives very wide perspective camera ranges.** Estella selects logarithmic depth when all depth-tested draws and screen effects in the camera's scene support it. Views with incompatible custom shaders, preserved depth or shared stereo draw lists keep standard depth. The authored near and far planes still control clipping.
