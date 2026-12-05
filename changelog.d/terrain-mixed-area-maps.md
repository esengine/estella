---
section: Fixed
commits:
  - fix(terrain): keep component and material map areas separate
---
**Terrain maps retain their own coverage.** A colour or occlusion map set on a terrain component covers its bounds without stretching a second map inherited from the terrain material. Live and baked terrain use the same projection.
