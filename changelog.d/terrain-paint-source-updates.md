---
section: Fixed
commits:
  - fix(terrain): refresh paint and collision from changed source files
---
**Saving a terrain layer's physical material updates live collision.** Terrains track the paint and physical material files they use and keep the last collision settings while loading a replacement. Unrelated asset changes leave their paint and collision in place.
