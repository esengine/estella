---
section: Fixed
commits:
  - "fix(terrain): refresh planar and spherical layers when source files change"
---
**Terrain layer edits refresh planar and spherical surfaces.** Saving a layer or one of its images updates the material, and an older asynchronous pack can no longer replace the latest edit.
