---
section: Fixed
commits:
  - fix(render): use the refracted bed depth for water absorption
---
**Water absorbs light by the depth of the refracted bed.** Shoreline foam and edge softness use the depth at the water surface's screen position, so refraction can show a shallow shelf without extending foam into the deeper water in front of it.
