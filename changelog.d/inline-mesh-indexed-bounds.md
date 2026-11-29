---
section: Fixed
commits:
  - fix(render): bound inline meshes by their indexed vertices
---
**Unused inline mesh vertices no longer enlarge selection bounds.** Clicking or box-selecting a mesh uses the bounds of the vertices referenced by its triangles. Rendering uses those same bounds when deciding whether the mesh is in view.
