---
section: Fixed
commits:
  - fix(tilemap): retain lazy tilesets for disabled layers
---
**Disabled tile layers keep their pending and loaded tilesets.** Enabling a layer again can reuse its existing tileset load even if other layers were removed in the meantime.
