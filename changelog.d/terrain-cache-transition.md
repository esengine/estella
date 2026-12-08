---
section: Fixed
commits:
  - fix(terrain): blend into virtual texture pages at the sharpness threshold
---
**Terrain texture detail changes gradually as the camera zooms.** The terrain blends from live layers to a baked page as that page reaches the requested sharpness.
