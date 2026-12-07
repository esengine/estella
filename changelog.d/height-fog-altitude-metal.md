---
section: Fixed
commits:
  - fix(render): keep height fog's falloff at a high altitude on Apple GPUs
---
**Height fog keeps its vertical falloff far above the origin on Apple GPUs.** On WebGPU there, fog and volumetric light around a camera at a very high altitude (2^28 units in the test scene) were drawn at one density from top to bottom of the frame: the shader compiler added the ray's local height to the render origin before taking the fog's base height from it, and a few units vanish in a number that size. The difference between the origin and the base height is now a value the compiler cannot fold into that sum. Other GPUs already drew the falloff.
