---
section: Changed
commits:
  - perf(render): omit the cloud pass above visible layers
---
**High-altitude views skip unused cloud passes.** Sky Atmosphere omits the half-resolution cloud pass and pauses cloud panorama baking when neither layer is visible above the camera. The sun's cloud shadows still reach the ground below.
