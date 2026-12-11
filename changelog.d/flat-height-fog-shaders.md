---
section: Changed
commits:
  - perf(render): specialize height fog shaders for flat worlds
---
**Flat worlds with height fog load faster on the first render.** They compile smaller fog shaders and switch to the planetary shaders if the fog is changed to follow a sphere.
