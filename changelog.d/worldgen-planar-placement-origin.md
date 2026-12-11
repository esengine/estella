---
section: Fixed
commits:
  - fix(worldgen): keep planar placements at their sampled world positions
---
**Planar placements stay on the sampled ground when the generator moves.** Already loaded objects and decorations keep their planned world positions, and newly streamed chunks use the same ground coordinates.
