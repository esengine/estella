---
section: Changed
commits:
  - perf(render): reuse world-projected terrain material parameters
---
**Distant terrain meshes reuse their texture projection parameters between frames.** The renderer refreshes the parameters when the render origin, material or sampler changes, keeping the same texture placement while reducing CPU work in large worlds.
