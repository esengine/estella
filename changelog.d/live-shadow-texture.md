---
section: Fixed
commits:
  - fix(render): refresh cached mesh shadows after texture writes
---
**Live changes to a mesh cutout texture refresh its shadow.** Updating the pixels of a base texture or strand coverage mask now invalidates the shadow tiles that read it, even if the mesh and material stay in place.
