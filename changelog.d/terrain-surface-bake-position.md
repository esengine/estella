---
section: Fixed
commits:
  - fix(terrain): refresh baked surfaces after terrain moves
---
**Baked terrain surfaces follow the terrain's position and detail distance.** Moving a terrain above a waterline updates its wet shading without waiting for unrelated page changes.
