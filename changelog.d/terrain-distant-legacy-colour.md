---
section: Fixed
commits:
  - fix(terrain): stabilize four-layer paint and colour far from the origin
---
**Four-layer terrain keeps smooth colour variation far from the origin.** Painted materials blend without straight bands caused by loss of world-coordinate precision.
