---
section: Fixed
commits:
  - fix(terrain): retain boundary texels when painting mixed weightmap grids
---
**Road paint covers the boundary between brush regions on mixed-resolution terrain weightmaps.** Both grids keep the shared row when a brush is rebased into a local paint window, so applying a road spline leaves a continuous surface.
