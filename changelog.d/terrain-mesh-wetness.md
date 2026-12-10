---
section: Fixed
commits:
  - fix(terrain): preserve mesh wetness bands at high altitudes
---
**Terrain materials keep their wetness bands at the authored height on meshes.** Modelled shorelines at high world coordinates now share the terrain renderer's waterline precision when the camera shifts the render origin.
