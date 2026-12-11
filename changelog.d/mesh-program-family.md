---
section: Changed
commits:
  - perf(render): share mesh program lookups across material instances
---
**3D scenes with many material instances spend less time selecting shader programs.** Meshes with compatible shader features share program lookups while retaining their own material settings.
