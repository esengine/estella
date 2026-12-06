---
section: Changed
commits:
  - perf(render): march contact shadows in clip space, with soft rays per quality level
---
**Contact Shadows cost less.** Each step of the march reads the surface's view depth with one dot product instead of three matrix products, which takes a quarter off the effect at the same look. The rays averaged for a soft edge are now a quality setting, `contactShadowRays`: 1 on low, 2 on medium and 4 on high, as before. They turn every frame, so a temporal pass averages more of the sun's disc than one frame draws. Measured on Bistro: high 8.0 to 5.8 ms, medium 5.2 to 2.1 ms, low 2.2 to 0.5 ms.
