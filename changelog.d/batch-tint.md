---
section: Fixed
commits:
  - fix(render): match linear triangle tints across batch and instance draws
---
**Triangle tinting.** In linear projects, inline meshes and immediate triangles now multiply vertex colours and tints in linear light, matching buffered triangles. Switching drawing paths no longer brightens dark colours.
