---
section: Added
commits:
  - "perf(render): a quality setting picks the filter a scene drawn below the screen's resolution is scaled up with - Low takes one bilinear read instead of the sharp filter's nine, and the Lighting 3D example on a Mali-G51 phone draws a frame in 30 ms instead of 41"
---
**Quality settings > Resolution has a Sharp upscale switch, off at Low, and small phone GPUs draw a scaled-up scene faster without it.** When the 3D scene is drawn below the screen's resolution, the sharp filter reads nine texels for each screen pixel to keep edges crisp; with the switch off the picture is scaled up with one bilinear read. On a Mali-G51 phone at 2400x1080 that took the scale-up from 15 ms to 3.5 ms a frame, and the Lighting 3D example from 41 ms to 30 ms, with the picture nearly unchanged. Medium and High keep the sharp filter.
