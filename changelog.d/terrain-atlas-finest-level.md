---
section: Fixed
commits:
  - fix(terrain): fit flat terrain to the atlas at minimum detail range
---
**Flat terrain settles on a complete set of pages on small atlases.** If the detail range cannot shrink enough to make the view fit, the terrain uses coarser patches on its existing grid. The visible area remains covered and the renderer stops requesting pages that cannot fit together.
