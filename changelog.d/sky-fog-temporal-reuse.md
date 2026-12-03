---
section: Changed
commits:
  - "perf(render): clouds and fog shafts reuse earlier frames"
---
**Clouds and fog shafts cost about a third less by reusing earlier frames.** The sky's marched clouds and the height fog's volumetric light now walk half their steps each frame, from a point in each step that moves frame to frame, and blend with what earlier frames walked in the same direction or at the same surface. Pixels with no usable history (the first frame, a camera cut, an edge just uncovered) still walk every step. On the Terrain & Water example at 1920 × 1080 the cloud pass went from 1.47 to 1.00 ms and the fog's volume pass from 0.94 to 0.52 ms, and the sky region of the picture differs by under 2 levels of 255 on average. `u_temporal: 0` (Reuse Previous Frames) on `skyAtmosphere` or `heightFog` turns it off.
