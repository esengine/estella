---
section: Changed
commits:
  - perf(water): turning the view keeps the water's mesh - it is built a little wider than the view and with a little more of it near, and is built again only when the view needs a tile it does not hold; splitting it by material is several times quicker
---
**Turning the view over a large water no longer rebuilds its mesh every frame.** The water's tiles are built a little past the edge of the view and with a little more of them near, so the mesh drawn is kept while the view turns or the eye moves a little, and built again only when it needs a tile it does not hold. Splitting the mesh by material and distance, which a rebuild does, is several times quicker. On the terrain and water example, orbiting the editor's view spent 2 to 2.5 ms a frame on the water where it spent 6.5 to 8, and a quarter as many frames ran past 25 ms. The profiler names the water's parts: `water.gather`, `water.ripples`, `water.tiles` (with its select, build, split and upload) and `water.optics`.
