---
section: Fixed
commits:
  - fix(terrain): wait for stitchable edges before switching atlases
---
**Terrain keeps the current surface during a quality or material change until the replacement patches can share their edges.** Patches prepared behind the current surface do not become draw history until they are placed.
