---
section: Added
commits:
  - feat(render): walls give back light in the 2D global illumination
---
**Walls give back light in the 2D global illumination.** A `ShadowCaster2D` now gives out the light that reached it, times the new `GlobalIllumination2D.bounce` (the walls' albedo, 0.5 by default; 0 is walls that only block), so a wall a lamp lights lights the floor round the corner. Each frame adds one more bounce, and the last frame's light is found through the last frame's view, so a moving camera does not smear it. It costs next to nothing over the gather itself.
