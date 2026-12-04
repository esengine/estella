---
section: Fixed
commits:
  - fix(render): preserve the upscaled image in dynamic global illumination
---
**Dynamic global illumination preserves the whole picture after temporal upscaling.** Both full- and half-resolution lighting modes retain the input colour resolution while using the scene's native depth resolution.
