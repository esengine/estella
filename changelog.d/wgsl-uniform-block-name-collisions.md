---
section: Fixed
commits:
  - fix(shaders): keep WGSL uniform blocks visible under GLSL bindings
---
**GLSL shaders keep their engine uniforms when translated to WGSL.** Shader names such as `frame` and `mc` can be used for local values while camera, time and material uniforms still read from the engine.
