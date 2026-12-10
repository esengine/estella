---
section: Fixed
commits:
  - fix(terrain): preserve the base under opacity-only paint layers
---
**Low-opacity terrain strokes fade in smoothly.** Terrain with only opacity-blended layers keeps the first layer underneath transparent paint, including when its material displaces the ground.
