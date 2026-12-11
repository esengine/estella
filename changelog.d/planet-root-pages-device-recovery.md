---
section: Fixed
commits:
  - fix(terrain): restore planet root pages from cached pixels
---
**Planets reappear as soon as the graphics device can draw again.** Recovery restores cached coarse height and paint pages while finer terrain streams in, even when the terrain provider takes time to respond.
