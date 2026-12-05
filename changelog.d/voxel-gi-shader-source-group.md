---
section: Fixed
commits:
  - fix(render): isolate post-process shader source groups
---
**Voxel GI uses its own composite shader on WebGL2.** Shader factories are resolved within their source groups, so local-light fog no longer overrides the Voxel GI composite.
