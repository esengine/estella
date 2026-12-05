---
section: Fixed
commits:
  - fix(terrain): preserve brightness across side projections
---
**Terrain projection blends no longer darken slopes as side sampling begins.** Terrain and Terrain Layers conserve their material weights throughout the transition.
