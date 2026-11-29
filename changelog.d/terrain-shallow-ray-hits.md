---
section: Fixed
commits:
  - fix(terrain): preserve shallow ray hits across cell sizes
---
**Shallow rays can pick finely gridded terrain.** Terrain picking resolves shallow intersections within the requested distance, including over flat ground.
