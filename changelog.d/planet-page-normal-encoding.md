---
section: Changed
commits:
  - perf(planet): reduce work inside terrain page normal encoding
---
**Planet terrain pages take less CPU time to encode.** The engine reuses working vectors and simplifies neighboring sample lookup while generating the same terrain textures.
