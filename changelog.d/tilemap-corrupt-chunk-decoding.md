---
section: Fixed
commits:
  - fix(tilemap): reject damaged chunk data consistently
---
**Tilemap tools reject damaged chunk data consistently.** The SDK and engine both reject truncated tile layers and invalid Base64 characters. The editor no longer reads a partial layer for bounds, collision previews, or tileset removal when the engine would refuse the data.
