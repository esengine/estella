---
section: Fixed
commits:
  - "fix(ssr): keep a still view's reflection history whole, and draw each surface's full lobe"
---
**Glossy reflections no longer lose what only a few of their rays find.** A glossy floor beside an object now shows the wall just past the object's edge in its reflection, where before that part went missing (on WebGPU almost entirely). The temporal pass used to hold each frame's history to the colours of the pixels around it, and a colour only a few rays reached was dropped whenever one frame's neighbours had none of it. It now does that only while the view moves, which is what it guards against. With the view still, the reflection matches the surface's GGX lobe within a few levels in the engine's reference checks, on both WebGL2 and WebGPU. Glossy surfaces also draw their rays from their full roughness lobe, where they stopped at roughness 0.32's: through the depth pyramid this costs nothing. An object moving in a rough reflection while the view is still now trails by a fraction of a second.
