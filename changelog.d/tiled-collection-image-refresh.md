---
section: Fixed
commits:
  - fix(tilemap): refresh collection atlases when their images change
---
**Tiled image collections pick up changes to their source images.** A saved image rebuilds the composed atlas, and an edit during the first load is picked up before the map appears.
