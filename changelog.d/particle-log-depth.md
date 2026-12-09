---
section: Fixed
commits:
  - fix(render): share logarithmic depth with particle materials
---
**Particle materials respect logarithmic camera depth.** The built-in lit and unlit particle shaders can use the same depth encoding as opaque geometry in the experimental mode, so particles in front of a surface remain visible and particles behind it stay occluded.
