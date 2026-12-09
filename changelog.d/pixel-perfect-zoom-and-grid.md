---
section: Fixed
commits:
  - "fix(camera): a pixel-perfect camera puts every whole world unit on a pixel edge - its zoom snaps to whole pixels a unit, the view's edges rather than its centre go on the grid, and under the design or integer render resolution it snaps to the target's own pixels"
---
**`Camera.pixelPerfect` now draws pixel art crisp, not only steady.** It used to snap the camera's position alone: a zoom
between whole pixels per unit still seamed and stretched texels unevenly, an odd-sized window put every texel edge half a
pixel off, and with the `design` or `integer` render resolution the camera snapped to the window's pixels while the scene
was drawn at its own, so it still shimmered. The zoom now snaps to a whole number of pixels per world unit (only ever
showing more of the world, never less), the view's edges snap rather than its centre, and under a render resolution the
projection is the target's exact size and the camera snaps to the target's pixels.
