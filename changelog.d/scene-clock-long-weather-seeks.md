---
section: Fixed
commits:
  - fix(render): integrate weather wind across long scene-clock seeks
---
**Long scene-clock seeks keep weather-driven clouds responsive and accurately placed.** The engine computes wind across full weather cycles and partial transitions directly. Non-finite seek requests leave the scene clock alone.
