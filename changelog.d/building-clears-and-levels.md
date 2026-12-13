---
section: Added
commits:
  - "feat(gameplay): a built piece keeps the generated world off its footprint and a foundation levels the ground under it - BuildPiece clearance and level, a Builder handed the world's zones reserves each piece it sets down, and a planet lays levelled plots over its generator, making again only the ground pages and collision tiles a plot reaches"
---
**Building clears and levels its ground.** A **Build Piece** has two new fields. `clearance` keeps the plants, grass and stones of a generated world off the piece's footprint, thinning back in over that distance. `level` brings the ground under the piece to its base, blending back to the ground's own height over the clearance, which is what a foundation wants on a slope.

Hand a `Builder` the world's zones (`new Builder(world, prefabs, physics, { zones: () => app.getResource(WorldGenRes).zones() })`) and each piece it sets down reserves its footprint; `builder.remove(piece)` gives the ground back. A piece levels when it stands on the ground or fits beside another piece that levels at the same height, so a row of floors along a slope all level, while a foundation set on top of a wall does not raise the ground to it.

A world zone's `flatten` can now be `'at'`, levelling to the height of the zone's own point. Planets honour levelling zones too: the planet lays each level over what its generator answers, in the ground drawn, its collision, height queries and the worlds placed on it, and only the ground pages and collision tiles a changed level reaches are made again while the old ones stay drawn.
