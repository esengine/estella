---
section: Fixed
commits:
  - fix(voxel): respect ray distance limits at solid boundaries
---
**Voxel rays can hit the surface at their exact distance limit.** A ray that reaches a solid boundary reports the surface and material at the limit. Queries with a negative or non-finite distance return no hit.
