---
section: Fixed
commits:
  - fix(editor): refresh viewport geometry after mesh changes
---
**Mesh outlines and mesh statistics refresh when a model file changes.** UUID and path references share the same geometry, filenames containing `#` or `%` open correctly, and a read from the previous project cannot replace the current preview.
