---
section: Fixed
commits:
  - fix(terrain): keep overview material blends continuous across page joins
---
**Tiled terrain keeps the transition into overview colours, normals and relief continuous along a shared edge.** The transition extends across adjoining fine pages when their coarse coverage continues.
