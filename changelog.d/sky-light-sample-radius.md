---
section: Changed
commits:
  - perf(render): reuse ray geometry in atmospheric light samples
---
**Sky Atmosphere takes less GPU work to sample the sun's light.** The shader reuses the ray's geometry to find each sample's altitude and keeps the same sample positions near the horizon.
