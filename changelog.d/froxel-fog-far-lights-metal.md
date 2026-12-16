---
section: Fixed
commits:
  - "fix(render): froxel fog keeps its local lights far from the world origin on Metal - the light offset is guarded against the compiler regrouping it, a froxel finds its screen tile from its own uv, and a light whose projection rounds by more than a tile is marked in every tile"
---
**Froxel fog keeps its local lights far from the world origin on every GPU.** On Apple GPUs the light around a lamp
hundreds of millions of units from the origin came out too bright, and a lamp past the sixteen lit directly vanished. The
compiler had regrouped the offset to the light, and the screen tile of each lamp came from a projection that rounds by more
than a tile at such distances. The offset is now computed in a fixed order, a fog cell finds its tile from its own screen
position, and a lamp whose position rounds that much counts in every tile.
