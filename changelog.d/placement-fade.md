---
section: Added
commits:
  - "feat(render): placements thin out over the end of their draw distance when asked - MeshInstances.fadeShare and a world plant's fadeShare, so ground cover no longer ends in a line across the land"
---
**Ground cover can fade out at the end of its draw distance instead of stopping in a line.** A new `fadeShare` on `MeshInstances`, and on a plant in `WorldRules.plants`, is the last share of the draw distance over which the placements thin out, each at its own distance, down to none at the draw distance. Each placement disappears and reappears at the same distance, so walking back and forth does not make it flicker. It is off by default. It is not used where a far version takes over at the draw distance.
