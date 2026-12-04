---
section: Fixed
commits:
  - fix(terrain): apply modifiers to tiled terrain edge samples
---
**Edited tiled terrain keeps its new heights and shading at the outer edge.** Page padding repeats the edited boundary heights, so leveling a plot up to the edge gives rendering and ground queries the same surface.
