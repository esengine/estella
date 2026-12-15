---
section: Fixed
commits:
  - fix(terrain): focus zoom detail on the visible height range
---
**Zoomed terrain keeps more ridge detail on small page atlases.** The engine and editor now use the camera's orientation and the terrain height range to place extra detail where the camera can see it. Ground outside that region keeps its ordinary coverage.
