---
section: Changed
commits:
  - "perf(terrain): a curved page of a tiled land reads its samples once - 1.4 ms a page where it took 2.0"
---
**A page of a tiled land is made in less time.** A page of a land kept as tiles found each of its 4489 points' tile by a key built for the point, and with `Smooth` on found sixteen samples for every point, one at a time. The samples a curved page runs through are now read once into a window, and a point's tile is remembered from the point before: a curved page takes 1.4 ms where it took 2.0 ms, and a flat one 0.79 ms where it took 0.92 ms (one thread of a desktop, tiles of 257 samples with two splatmaps). These pages are still made on the main thread: the tiles are there, and making them elsewhere would keep a second copy of every tile in memory.
