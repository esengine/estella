---
section: Fixed
commits:
  - fix(render): preserve tilted underwater boundaries in large worlds
---
**Underwater fog follows the authored waterline far from the world origin.** A tilted surface keeps its position and narrow transition at large coordinates, preserving which parts of the picture are above water.
