---
section: Fixed
commits:
  - "fix(render): the light grid's buffers have a fixed size in the shaders, so Metal does not work it out in every lit pixel"
---
**Lit surfaces on Apple GPUs cost what they did before 0.138.0 again.** On a Mac, and wherever else WebGPU runs on Metal, shading a lit mesh took the GPU five to six times as long, however few lights the scene had. The two buffers that hold the lights past the first sixteen had no size in the shader, so every pixel began by dividing one out, and what the WebGPU library puts in a division on Apple's GPUs is slow. The buffers have a fixed size now. A view that is lit by more than sixteen lights takes 0.9 MB of video memory for them, however many it has.
