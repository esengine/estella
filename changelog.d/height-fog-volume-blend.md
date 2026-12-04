---
section: Fixed
commits:
  - fix(render): preserve height fog shape as volumes fade
---
**Height Fog fades without shifting its layer or moving its sun.** A single active volume fades the opacity of both haze and volumetric light. Its base height, start distance and lighting settings stay in place, and overlapping volumes blend from the settings currently in use.
