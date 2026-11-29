---
section: Changed
commits:
  - perf(tilemap): retain unchanged layer tables during tileset hot reload
---
**Tileset hot reload keeps unchanged layers intact.** Updating one tileset rebuilds the tables of the layers that use it. Other layers keep their colliders and animation state.
