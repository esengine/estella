---
section: Changed
commits:
  - perf(terrain): size surface atlases to terrain and device limits
---
**Terrain virtual textures use smaller atlases on small grounds.** Bounded terrain reserves only enough slots for its baked pages, and WebGL can use a smaller atlas when the device has a lower texture-size limit.
