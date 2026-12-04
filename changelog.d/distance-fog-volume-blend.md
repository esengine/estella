---
section: Fixed
commits:
  - fix(render): preserve distance fog range while volumes fade
---
**Distance Fog fades without pulling the fog threshold toward the camera.** A volume fades its fog intensity, while overlapping volumes blend their fog ranges from the visible settings. Default distances follow project units, and distances saved in a scene are read in that scene's units.
