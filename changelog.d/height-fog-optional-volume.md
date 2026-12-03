---
section: Changed
commits:
  - perf(render): skip the inactive height fog volume pass
---
**Height Fog skips the volume pass when it cannot contribute light.** The full-resolution haze still draws when volumetric light is off, when the effect uses a manual sun, or when there is no distance to march.
