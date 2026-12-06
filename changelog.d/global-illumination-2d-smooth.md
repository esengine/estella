---
section: Added
commits:
  - feat(render): a smooth merge for the 2D global illumination
---
**A smooth merge for the 2D global illumination.** `GlobalIllumination2D.smooth` merges each cascade with a ray to every probe of the next one (the bilinear fix) instead of one ray and a filter. It removes the faint square blotches round an emitter's light, and stops a probe across a thin wall lending its light through it. It is off by default because the cascades cost about 2.4 times as much: at 1920×1080 on a desktop GPU the whole gather goes from about 1.3 to 2.4 ms.
