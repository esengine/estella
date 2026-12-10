---
section: Fixed
commits:
  - fix(render): align planetary cloud shadow receiver altitudes
---
**Planetary cloud shadows keep their shape far from the world origin.** Surfaces use the same local altitude as the cloud shadow map, preserving the transition from cloud shade to direct sunlight.
