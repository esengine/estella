---
section: Fixed
commits:
  - fix(render): preserve contact shadows across camera projections
---
**Contact shadows work in orthographic views and wide perspective views.** Orthographic shadows now compare the ray and the surface in world units. Contact shadows also keep logarithmic depth available, so enabling them no longer brings back broken patches on distant terrain and water.
