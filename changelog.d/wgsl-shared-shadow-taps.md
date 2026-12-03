---
section: Fixed
commits:
  - fix(shader): sync shared shadow taps in the WGSL contract
---
**The GLSL-to-WGSL translator recognizes the engine's current shared shadow taps.** The generated contract now exposes the same frame uniform as the shaders.
