---
section: Fixed
commits:
  - fix(terrain): keep slope-based paint when editing tiled ground
---
**The first paint stroke on tiled ground keeps the terrain's slope-based materials.** Rectangular landscapes use the sample spacing of each axis. The paint maps also keep the slope at the outer edge and can initialize from the loaded tile while a neighbor is still streaming.
