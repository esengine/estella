---
section: Changed
commits:
  - "perf(water): step the settled wavelet grid about the eye one frame in four"
---
**The water's wavelet grid about the eye costs about half as much once it has settled.** It holds the swell's envelope, which stops changing where nothing in the water moves: after it has taken the steps it needs to settle it is stepped one frame in four, still following the eye, and what reads it reads the window it was last stepped on. A camera cut that moves its window far steps it every frame again until the new water has settled. On an RTX 3060 at 1080p the water's GPU bakes went from about 0.82 to about 0.46 ms in a rocky-coast scene (WebGPU; the frames were noisy, the median of three).
