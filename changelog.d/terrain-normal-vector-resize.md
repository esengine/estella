---
section: Fixed
commits:
  - fix(terrain): preserve normal directions when resizing layer textures
---
**Resized terrain normal maps keep their relief.** Ground and planet layers filter complete strengthened normals when preparing texture arrays, preserving the lighting direction when the source map is smaller or larger than its layer slice.
