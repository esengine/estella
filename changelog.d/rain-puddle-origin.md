---
section: Fixed
commits:
  - fix(render): anchor rain puddles and wet spots to world coordinates
---
**Rain puddles and wet spots stay in place when the renderer moves its origin.** Rain shading and screen-space reflections share the same wet-surface pattern and use the wet-ground map in the current frame. Existing scenes keep their wetness and puddle size settings, with new puddle and wet-spot patterns.
