---
section: Fixed
commits:
  - fix(tilemap): sync saved grid geometry without waiting for a tileset
---
**Saved tilemaps use the correct grid before a tileset is assigned.** Opening or reimporting a layer restores its cell size and layout along with its saved tiles, so picking addresses the same cells as the scene.
