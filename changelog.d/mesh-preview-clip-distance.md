---
section: Fixed
commits:
  - fix(render): scale mesh preview clip planes with model bounds
---
**Small meshes stay visible in asset previews.** Mesh and material previews now size their camera's depth range to the model, preventing small imported geometry from disappearing behind the near plane.
