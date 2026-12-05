---
section: Changed
commits:
  - "perf(water): read four bubble cells, not nine, for the swell's foam"
---
**The swell's foam costs about a third less to draw, and looks the same.** Its bubbles are found among the four cells about the nearest corner instead of all nine about a point (exact for every distance the foam reads), its noise gives two values per lookup, and its hash no longer uses a sine. On an RTX 3060 at 4K the water's pass went from 6.73 to 6.54 ms in a rocky-coast scene (WebGPU), against 6.16 ms with the foam's bubbles left out altogether.
