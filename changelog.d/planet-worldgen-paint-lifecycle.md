---
section: Fixed
commits:
  - fix(worldgen): retire a planet's biome paint when the world changes
---
**Disabling biome paint on a generated planet restores the provider's terrain colours.** Removing or replacing a WorldGen also clears its paint while preserving any painter that has already replaced it.
