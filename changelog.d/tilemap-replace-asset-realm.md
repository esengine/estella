---
section: Fixed
commits:
  - fix(tilemap): reacquire lazy tilesets after an asset realm swap
---
**Painted tile layers follow the current asset realm.** When an app replaces its asset loader, painted layers retire the previous loader's tile metadata and reload the same referenced paths from the new loader. Late completions from the previous loader are released.
