---
section: Fixed
commits:
  - fix(terrain): use both axes when selecting overview detail
---
**Rectangular tiled terrain keeps its height and paint detail where the overview is too coarse.** Terrain pages switch to overview-only sampling once their spacing is coarse enough on both axes.
