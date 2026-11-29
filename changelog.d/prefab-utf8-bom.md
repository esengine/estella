---
section: Fixed
commits:
  - fix(content): read prefab byte-order marks consistently
---
**Prefabs saved with a UTF-8 byte-order mark load and package correctly.** The world cooker can place them into cells, and exported builds stage them as ordinary JSON.
