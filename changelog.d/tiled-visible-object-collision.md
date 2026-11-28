---
section: Fixed
commits:
  - fix(tilemap): exclude hidden objects and tile sprites from object collision
---
**Code-loaded Tiled maps skip hidden shapes and decorative tile objects when generating object colliders.** Hidden parent groups also exclude their children, matching the scene loader’s visibility rules.
