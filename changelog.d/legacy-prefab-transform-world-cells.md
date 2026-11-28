---
section: Fixed
commits:
  - fix(world): honor legacy prefab instance transforms in cell placement
---
**Legacy prefab transform overrides place instances in the correct world cells.** Play and export honor positions added with `LocalTransform` or `WorldTransform`, matching the editor's expanded scene in both 2D and 3D.
