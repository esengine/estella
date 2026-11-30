---
section: Fixed
commits:
  - fix(assets): resolve portable paths for mesh GI bakes
---
**Mesh lighting bakes use the same paths in the editor and packaged builds.** Explicit bake references can use paths relative to the mesh, Windows separators, or local URL suffixes, and the export includes both files when it includes the mesh.
