---
section: Changed
commits:
  - perf(render): skip mesh bounds in cloud-only shadow planning
---
**Cloud shadows spend less CPU time planning when mesh shadows are disabled.** The shadow atlas uses the camera and the sky's shadow extent directly.
