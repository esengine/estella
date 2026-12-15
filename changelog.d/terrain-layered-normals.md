---
section: Fixed
commits:
  - fix(terrain): filter oblique ground normals on layered materials
---
**Layered terrain shows fewer dark specks on distant slopes.** Terrain Layers now uses the same ground normal filter as the default terrain shader. The filter follows the projected slope and keeps its extra samples within the current height atlas page.
