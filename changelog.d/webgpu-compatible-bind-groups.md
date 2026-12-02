---
section: Changed
commits:
  - perf(render): preserve compatible WebGPU bind groups across pipeline switches
---
**WebGPU keeps compatible resource bindings across pipeline switches.** Scenes that alternate rendering states such as blend modes spend less CPU time submitting draws when those states share uniforms or textures.
