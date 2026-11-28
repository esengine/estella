---
section: Fixed
commits:
  - fix(editor): expire HLOD proxies when the partition grid changes
---
**HLOD shows when a world grid change requires new proxy meshes.** Changing the cell size or switching between the 2D and 3D planes can invalidate a proxy even when its cell name and members stay the same.
