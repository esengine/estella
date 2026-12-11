---
section: Fixed
commits:
  - fix(water): preserve opaque backdrops through underwater refraction
---
**Opaque backdrops remain visible from underwater.** In scenes that render the sky under the scene colour, both nearby water and the distant ocean keep fully covered backdrops that leave depth clear. Open sky still uses the light along the refracted ray.
