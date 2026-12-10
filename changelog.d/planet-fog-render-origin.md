---
section: Fixed
commits:
  - fix(render): keep planetary fog stable across render origins
---
**Moving the render origin preserves fog on every side of a planet.** The renderer passes the remaining precision of all three origin coordinates to the fog shaders, so distant terrain retains the expected haze as the camera moves across a large world.
