---
section: Fixed
commits:
  - fix(terrain): level zones from the unmodified surface triangle
---
**Terrain zones level to the ground actually under their centre.** Centres between grid points use the same surface triangles as ground queries and collision, with existing modifiers excluded from the reference height.
