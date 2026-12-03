---
section: Changed
commits:
  - perf(render): share soft shadow taps through frame constants
---
**Soft shadows use a shared GPU sampling table.** GLSL and WGSL read the same tap offsets from an engine uniform buffer. The renderer initializes the table once and keeps the same blocker search and shadow filter.
