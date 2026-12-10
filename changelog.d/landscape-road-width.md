---
section: Fixed
commits:
  - fix(terrain): align tapered roads with terrain grading
  - fix(editor): preview the eased width of landscape roads
---
**Tapered terrain roads use the same width in the editor outline, generated mesh, and terrain grading.** Applying the spline follows the easing at both ends of a taper. Straight meshes gain enough subdivisions to preserve the taper.
