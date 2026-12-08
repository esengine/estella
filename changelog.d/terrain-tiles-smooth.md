---
section: Added
commits:
  - "feat(terrain): a land kept as tiles is curved between its samples too - Smooth on a tiled Terrain, across its tiles"
  - "feat(terrain): refine on a land written as tiles"
---
**A large land is round close to as well.** `Smooth` curved the ground between the samples of one heightmap and left a land kept as tiles (a `.esterrain`) joined flat, so the lands large enough to need tiles were the ones still facets at your feet. A tiled Terrain now curves the same way: through sixteen samples, across a seam where they lie in more than one tile, and as the ground was going where the tile beyond is not in memory yet. Its pages finer than its samples, its collision and what is placed on it read the one curve; a page at the land's own samples or coarser is as it was. `refine: 2` or `4` on a land's source now applies with `tiles: true` too.
