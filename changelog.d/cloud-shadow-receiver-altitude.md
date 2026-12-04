---
section: Fixed
commits:
  - fix(render): resolve cloud shadows at the receiver altitude
---
**Cloud shadows follow the height of the terrain.** A camera above the clouds can see shaded ground and sunlit peaks in the same view. With two layers, only the clouds above each surface contribute to its shadow.
