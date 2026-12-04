---
section: Fixed
commits:
  - fix(terrain): paint area weight maps on mismatched grids
---
**Terrain brushes support area weight maps of different resolutions.** Brushes read both maps together and write changes to each map at its original resolution, including fine strokes that only reach a texel in the denser map.
