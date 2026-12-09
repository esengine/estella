---
section: Fixed
commits:
  - fix(terrain): close material displacement seams at LOD corners
---
**Displaced terrain corners stay joined across detail levels.** Patches sample the height texture at the same resolution wherever different levels meet at a corner, including edge vertices that move onto it as the terrain changes detail.
