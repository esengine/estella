---
section: Fixed
commits:
  - fix(render): integrate planet fog density across light steps
---
**Volumetric light is steadier in thin fog on planets.** Height Fog integrates density along each step, while terrain and clouds still shade the light at the sampled positions.
