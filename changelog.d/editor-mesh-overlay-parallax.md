---
section: Fixed
commits:
  - fix(editor): align mesh overlays with render parallax
---
**Mesh overlays follow the mesh as the camera moves.** Selection bounds, wireframes, silhouettes and normals use the same parallax offset as the rendered mesh, including in rebased scenes.
