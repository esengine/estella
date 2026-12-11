---
section: Fixed
commits:
  - fix(render): filter highlights over planet curvature
---
**Glossy planet terrain keeps stable highlights in orthographic views.** The lighting filter accounts for changes in the ground normal within a pixel, so highlights stay visible between pixels without flashing at their centres.
