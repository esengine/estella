---
section: Changed
commits:
  - "perf(worldgen): a layer's chunks are at least a sixth of its draw distance - each chunk is a set of draws the renderer looks at every frame in view or not, so a layer reaching a kilometre in chunks of eighty metres walked hundreds of sets for a few plants each"
---
**A far-reaching world layer is no longer cut into hundreds of tiny chunks.** A layer's chunks are now at least a sixth of its `drawDistance`, and the far versions of its plants are grouped the same way. Every chunk is a set of draws the renderer looks at each frame whether it is in view or not, so trees drawn a kilometre out in 80-metre chunks were hundreds of sets for a few trees each: on the probe planet the frame's render collect walked 2,297 sets and now walks 1,079, and took less than half the time. Only how placements are grouped changes, never where they stand. `layerChunkSize` gives the side a layer gets.
