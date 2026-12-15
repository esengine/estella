---
section: Changed
commits:
  - perf(water): keep baked caustic tracing out of procedural receiver lighting
---
**Water materials compile a smaller surface shader.** The water surface now skips unused code for tracing baked caustics. Underwater light shafts still follow the baked light field.
