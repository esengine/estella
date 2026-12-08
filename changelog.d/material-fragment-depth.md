---
section: Fixed
commits:
  - fix(render): honor material fragment depth on WebGPU and with a depth prepass
---
**Custom materials can write fragment depth across WebGL and WebGPU.** GLSL depth writes are carried into the generated WGSL shader, and a mesh with a fragment depth override keeps that depth when the prepass is enabled.
