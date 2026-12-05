---
section: Fixed
commits:
  - fix(render): preserve height fog gradients after world origin rebasing
---
**Height fog keeps its vertical gradient far from the world origin.** Fog extinction and volumetric sunlight use the same height relative to the fog base, preserving subtle changes in visibility across distant surfaces.
