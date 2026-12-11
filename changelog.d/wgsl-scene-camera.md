---
section: Fixed
commits:
  - "fix(shaders): the GLSL a WebGPU build translates knows the scene camera and the water pattern's phase - the engine's frame and light blocks gained them and the table the translation reads was not made again, so Foliage and every shader naming either failed to translate and drew nothing under WebGPU"
---
**Grass and water draw again under WebGPU.** A shader naming the scene camera or the water pattern's phase failed to translate
from GLSL, so Foliage drew nothing there.
