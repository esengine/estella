---
section: Fixed
commits:
  - fix(foliage): select one mesh per orthographic grass cell
---
**Orthographic grass draws one level of detail per cell.** The renderer picks the mesh by its screen size, so near and far versions no longer overlap and the far version stays visible when zoomed out.
