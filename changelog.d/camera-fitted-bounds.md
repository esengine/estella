---
section: Fixed
commits:
  - fix(camera): clamp bounds to the effective orthographic view
---
**Orthographic cameras respect level bounds after screen fitting.** Camera bounds now use the same view size as the renderer, including design-resolution fitting, fixed render resolution, and pixel-perfect projection.
