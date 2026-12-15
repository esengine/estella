---
section: Fixed
commits:
  - fix(render): keep froxel fog history aligned at distant coordinates
---
**Local lights keep their shape in temporal volumetric fog far from the world origin.** Blending previous frames could spread the glow on one side and flatten it on the other. Froxel fog now reads the same cell for a stationary camera and projects camera motion separately from the short distance to the cell.
