---
section: Fixed
commits:
  - fix(render): close pixel gaps in spherical terrain
---
**Close pixel gaps in spherical terrain.** Adjacent patches keep their shared edge positions when projected, closing small holes that could show the background through the planet.
