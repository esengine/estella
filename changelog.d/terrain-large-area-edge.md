---
section: Fixed
commits:
  - fix(terrain): preserve large bounded terrain edges and surface detail
---
**Large terrain areas keep precise edges and surface detail.** Patches and baked textures use the same nearby coordinate frame, so the fractional boundary clips where it was authored even far from the terrain centre.
