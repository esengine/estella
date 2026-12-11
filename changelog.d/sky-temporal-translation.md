---
section: Fixed
commits:
  - fix(render): reproject sky history by view direction
---
**The sky stays in place when a perspective camera moves sideways.** Temporal anti-aliasing and upscaling track the sky by view direction, keeping the sun's edge from trailing with camera translation.
