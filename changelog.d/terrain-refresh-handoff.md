---
section: Fixed
commits:
  - fix(terrain): retain rendered tiles until refreshed images are ready
---
**Terrain stays visible while a replacement tile image is temporarily unavailable.** Even after decoded tile data leaves memory, the renderer keeps existing pages until it can read the new heights and previously loaded paint layers.
