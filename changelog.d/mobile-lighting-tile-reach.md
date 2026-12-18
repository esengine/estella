---
section: Changed
commits:
  - "perf(render): the mobile lighting level leaves out the lights whose sphere reaches no part of a pixel's screen tile, as the full composition does - Rose Abbey at Low under Vulkan on a Mali-G51 draws 177 ms a frame instead of 221"
---
**The Mobile 3D lighting level skips lights that cannot reach the part of the screen a pixel is in.** The full lighting already looked up, per screen tile, which lights' spheres reach it; the Mobile level now does the same instead of working out every light for every pixel, alongside the lights a lightmap already holds. On a Mali-G51 phone at Low, the baked Rose Abbey example draws a frame in 177 ms instead of 221 ms under Vulkan; under OpenGL ES it is about the same (184 ms against 182 ms).
