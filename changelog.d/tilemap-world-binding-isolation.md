---
section: Fixed
commits:
  - fix(tilemap): keep partial native bindings scoped to their world
---
**Tilemap operations keep editor and preview layers separate on older cores.** When the core supports world-scoped tilemaps but lacks a particular binding, the SDK uses the supported fallback for that world instead of reading or changing a layer with the same ID in the active host.
