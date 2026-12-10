---
section: Fixed
commits:
  - fix(terrain): blend normals with distant layer textures
---
**Terrain lighting follows the wider texture repeat in the distance.** Layer materials now blend normal maps together with their colour and mask on both ground and cliff projections.
