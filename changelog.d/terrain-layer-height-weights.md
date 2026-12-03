---
section: Changed
commits:
  - perf(terrain): calculate layer height weights together
---
**Terrain and Planet do less work to blend painted layers.** The shader works out the four height weights together when height blending contributes, and uses the paint weights directly when it does not.
