---
section: Fixed
commits:
  - fix(terrain): align endless ground displacement with its material
---
**Displaced detail stays under its texture on endless terrain.** Layer heights use the same world-anchored coordinates as the visible material when the camera travels far from the terrain origin.
