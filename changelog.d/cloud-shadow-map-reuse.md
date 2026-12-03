---
section: Changed
commits:
  - "perf(render): keep the sun's cloud shadow map until the clouds move"
---
**The sun's cloud shadow map is redrawn only when the clouds have moved.** It was drawn again every frame, though the clouds drift about a metre a frame against a map texel of tens of metres. Now it stays in the shadow atlas until the clouds' drift or evolution, the sun, the camera's height or the sky's settings move it by a quarter of a texel, the map is recentred, or 60 frames have passed; a frame that redraws every mesh shadow then clears each of their squares instead of the whole atlas. On the Terrain & Water example the map was redrawn about one frame in twenty, and the frame's GPU time went from 16.8 to 15.1 ms.
