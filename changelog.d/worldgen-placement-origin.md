---
section: Fixed
commits:
  - fix(worldgen): preserve planar placement coordinates at distant origins
---
**Generated objects stay on their planned ground in large worlds.** Planar placement preserves the generator's parent-relative position and fallback altitude, and merged meshes and plant instances keep their vertices relative to a nearby altitude.
