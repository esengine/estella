---
section: Changed
commits:
  - perf(terrain): repair only changed patches on stable terrain and planets
---
**Terrain and planets spend less CPU time checking unchanged patches.** When the visible patches stay the same, the engine uses component changes to find which transforms and meshes need repair. It checks the full set if change records are incomplete or a previous update was interrupted.
