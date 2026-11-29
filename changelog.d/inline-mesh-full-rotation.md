---
section: Fixed
commits:
  - fix(render): draw inline meshes with their full world rotation
---
**Inline meshes honor pitch and yaw as well as roll.** Their drawn geometry now follows the full world transform already used by culling and editor bounds.
