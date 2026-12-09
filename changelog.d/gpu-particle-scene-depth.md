---
section: Fixed
commits:
  - fix(render): decode scene depth consistently for GPU particle collisions
---
**GPU particle collision uses the captured camera's depth encoding.** On WebGPU, particles reconstruct the scene surface from the previous view's projection and clip planes. This retains perspective depth precision and makes collision work with experimental logarithmic depth.
