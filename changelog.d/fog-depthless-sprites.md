---
section: Fixed
commits:
  - fix(render): preserve depthless sprites at full coverage against fogged skies
---
**Sprites stay visible as they fade to fully opaque over a fogged sky.** Height fog, froxel fog and underwater effects now keep the sprite colour when it covers the background without writing depth. The uncovered sky still receives the full effect.
