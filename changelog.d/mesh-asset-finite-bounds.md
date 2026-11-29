---
section: Fixed
commits:
  - fix(render): reject invalid bounds when uploading mesh assets
---
**Mesh asset uploads reject invalid bounds.** New and recovered meshes must have finite, ordered local bounds, keeping malformed geometry out of rendering, culling, and selection.
