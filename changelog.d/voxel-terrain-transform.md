---
section: Fixed
commits:
  - fix(voxel): align the drawn terrain with its query and collision origin
---
**Voxel terrain stays aligned with its queries and collision geometry.** The drawn chunks follow the terrain's world position, including parent-relative offsets in rebased worlds, while keeping terrain axes and scale consistent with the voxel field.
