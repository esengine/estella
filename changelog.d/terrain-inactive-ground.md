---
section: Fixed
commits:
  - fix(terrain): suspend ground queries and collision with inactive terrain
---
**Terrain hidden by an inactive parent no longer leaves invisible collision behind.** Ground sampling, rays, and placement skip inactive terrain. Re-enabling the parent restores the same terrain without reloading its source.
