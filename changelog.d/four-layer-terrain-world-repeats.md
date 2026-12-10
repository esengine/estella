---
section: Fixed
commits:
  - fix(terrain): preserve four-layer texture repeats far from the origin
---
**Four-layer terrain keeps its texture detail far from the world origin.** Its fine and wide repeats, randomized hex tiles and rock side projections use the same world-space phase as the renderer moves its origin.
