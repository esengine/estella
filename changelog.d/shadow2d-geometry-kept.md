---
section: Changed
commits:
  - "perf(render): 2D shadow geometry is kept while its lights and shapes stand still - a frame whose occluders, points and lights match the last one's keeps its triangles and does not upload them again, and one where only some lights moved builds those lights alone"
---
**2D shadows cost almost nothing while nothing moves.** The triangles a 2D shadow is drawn from were built again every
frame for every light and every occluder. Now a frame where the occluders and lights stand as they did keeps the last
frame's triangles and does not upload them again. When only a lamp moves, such as a torch carried through a room of still
walls, only that lamp's shadows are built again. In a scene of eight shadowed lamps and 256 occluders, the shadow geometry
went from about 0.9 ms a frame at phone speed to about 0.1 ms.
