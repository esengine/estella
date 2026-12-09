---
section: Fixed
commits:
  - fix(foliage): share one perspective LOD boundary for meshes and proxies
---
**A plant's detailed mesh and distant proxy hand over at the same distance in a perspective view.** Both use the plant's placement origin for that boundary, so differently sized meshes cannot draw the plant twice at the transition.
