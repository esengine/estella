---
section: Changed
commits:
  - "perf(foliage): grass is grown by the GPU from one patch of blades a field shares and a grid of the ground under each cell - every cell built and kept its own blades, so a dense meadow held hundreds of megabytes of geometry in the JS heap and made its cells on workers before they could stand"
---
**Grass is grown by the GPU and costs a fraction of the memory.** A grass Foliage on the Foliage shader no longer builds the
blades of each cell: every cell draws one patch of blades the field shares, and the vertex shader stands each blade on the
ground from a small grid of the cell (the ground's height, how many blades stand there, how tall they are), turning the patch
round each cell so no two show one pattern. In a meadow of 20 000 blades a cell the JavaScript heap went from 970 MB to
330 MB, the engine's from 141 MB to 68 MB, and cells stand as soon as they are wanted rather than after a worker has built them.
The wind, the parting round what touches the grass, the far versions, the palette and the colour map are drawn as before;
a Foliage material whose shader does not know the grid draws its grass the old way.
