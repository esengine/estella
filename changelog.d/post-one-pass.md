---
section: Changed
commits:
  - "perf(postprocess): at Low the bloom, the grade and the edge smoothing are laid on in one pass over the screen instead of three, and the bloom gathers its light with four taps instead of sixteen"
---
**Effects at the end of the picture cost less at Low.** At the Low level bloom, Color Grade, Vignette, Film Grain and FXAA are drawn as one pass over the screen instead of one each, and bloom looks for bright light with a quarter of the reads. The picture is the same to the eye. Rose Abbey on a Mali-G51 draws a frame in 87 ms instead of 96 under OpenGL ES, and in 117 instead of 123 under Vulkan. The new quality setting Finish in one pass (`postOnePass`) turns it on or off at any level. An effect that has to stand between them, such as Lens Distortion, is still drawn on its own.
