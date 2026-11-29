---
section: Fixed
commits:
  - fix(tilemap): retire old metadata when live tileset references change
---
**Changing a tile layer's tilesets clears the old tile metadata.** Removing or replacing tilesets retires their render slots, animations, properties, and collisions while preserving painted cells. A replacement uses its own metadata when it loads.
