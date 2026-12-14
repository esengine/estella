---
section: Changed
commits:
  - "feat(gameplay): a foundation stands on uneven ground on a footing instead of levelling it - BuildPiece footing replaces level: the base goes to the highest ground under the footprint, the footing reaches down to the rest, and the piece may not go where the ground falls further than it"
---
**A foundation stands on a footing and leaves the ground as it is.** `BuildPiece.level` is gone: a foundation no longer flattens the planet or the terrain under it. `BuildPiece.footing` takes its place, how deep the piece's sides or legs reach below its base. Set on the ground, the piece stands with its base at the highest ground under its footprint and its footing reaching down to the rest; where the ground falls further than that, or is missing under part of it, it may not go, and `aim.footing` says how far it had to reach. A piece still keeps plants off its footprint out to its `clearance`.
