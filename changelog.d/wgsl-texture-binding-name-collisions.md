---
section: Fixed
commits:
  - fix(shaders): isolate generated WGSL texture and parameter names
---
**GLSL effects and materials keep their texture bindings on WebGPU.** Translating shaders that use names such as `t0`, `s0` or a sampler parameter's name with an `_s` suffix no longer hides texture bindings or produces duplicate parameters.
