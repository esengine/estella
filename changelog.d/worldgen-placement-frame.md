---
section: Fixed
commits:
  - fix(worldgen): keep generated placements aligned to the ground frame
---
**Generated objects and decorations stay aligned to the sampled ground.** Rotating or scaling a world generator's hierarchy no longer tilts, stretches, or scatters placements away from the positions chosen by the rules.
