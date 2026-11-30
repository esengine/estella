---
section: Changed
commits:
  - fix(app): pass over one animation frame at most while the GPU finishes the last
---
**A web or mini-game that waits for the GPU now gives up at most one animation frame, not up to 250 ms.** A host that
reports a finished frame late could hold a light game near 20 fps. Profile captures record the skip as `gpuSkips` on each
frame (`FrameTiming.gpuSkips`), so the time between frames that belongs to no system can be told apart.
