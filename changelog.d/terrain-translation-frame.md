---
section: Fixed
commits:
  - fix(terrain): draw terrain and roads in their shared world frame
---
**Terrain and its generated roads stay aligned with ground queries and collision under rotated or scaled parents.** They follow the terrain entity's world position and keep their authored dimensions. Generated render meshes are also excluded from scene saves.
