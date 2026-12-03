---
section: Changed
commits:
  - "perf(render): redraw the sun's cloud shadow map a strip at a time"
---
**The sun's cloud shadow map no longer costs a whole redraw at once.** It was kept until the clouds moved and then drawn again in one frame, a spike of the map's full cost every twenty frames or so (1.7 ms at 1080p on the Terrain & Water example). Now each quarter of it remembers what it was drawn from and is drawn again on its own, one a frame, before it drifts half a texel: a frame that draws it pays about 0.44 ms, and about one frame in four draws one. A new atlas, tile, sky setting or recentred map still redraws it whole.
