---
section: Fixed
commits:
  - fix(worldgen): keep parented zones aligned with rebased terrain
---
**World zones affect the ground where they are placed in large worlds.** Parented zones preserve their local offsets when flattening terrain, assigning biomes, or excluding generated objects.
