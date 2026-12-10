---
section: Fixed
commits:
  - fix(water): anchor far caustics to the world
---
**Far caustics stay in place when the render origin moves.** The light pattern beyond the baked caustic window now keeps its world-space phase in both WebGL and WebGPU.
