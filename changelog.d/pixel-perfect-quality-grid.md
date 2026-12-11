---
section: Fixed
commits:
  - fix(render): keep pixel-perfect cameras on their pixel grid
---
**Pixel-perfect cameras keep sharp, evenly sized pixels at every quality level.** Each pixel-perfect view keeps the render grid used to snap its camera, while other views can still use quality-based resolution scaling.
