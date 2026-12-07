---
section: Changed
commits:
  - perf(land): a land's horizon stays on the grid it was found on - a 4097 land with occlusion bakes in 760 MB where it took 1.2 GB
---
**A large land with `occlusion` bakes in a third less memory.** The horizon is found on a grid of 513 samples a side, but its eight ways were each kept at the land's own size: half a gigabyte for a land of 4097. They are now kept as found and read at the land's size a way at a time as the pictures are written: 763 MB for the whole bake where it took 1.19 GB. The occlusion and horizon pictures are the same byte for byte; a layer laid by `shaded` or `open` can differ by a rounding at its edge.
