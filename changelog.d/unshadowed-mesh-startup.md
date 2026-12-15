---
section: Changed
commits:
  - perf(render): skip mesh shadow filtering on GL views without shadow lights
---
**WebGL scenes without mesh shadows can compile lit materials faster.** The renderer skips the shadow filter when no light requests it. Adding the first shadow light at runtime can pause rendering while the full shader compiles. For a light that will turn on later, configure mesh shadows at load time and leave the light disabled or at zero intensity on an active entity.
