---
section: Fixed
commits:
  - fix(render): filter sway sprites using their bent texture coordinates
---
**Sway sprites filter compressed textures consistently across renderers.** Colour and normal maps now use the footprint of the bent sprite, reducing aliasing on fine patterns where the wind squeezes them together. WebGL and WebGPU use the same shader source.
