---
section: Fixed
commits:
  - fix(render): shade scene sunlight shafts under clouds
---
**Screen-space shafts that follow the scene sun now dim under cloud shadows.** They use the same cloud shadow map as scene lighting and stay bright when the camera is above the clouds.
