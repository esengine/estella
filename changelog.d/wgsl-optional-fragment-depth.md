---
section: Fixed
commits:
  - fix(render): preserve optional fragment depth in generated WGSL
---
**Draw shaders with optional depth into colour-only targets on WebGPU.** Generated WGSL declares a fragment depth output only in the variants that use it, so the first visible frame of layered terrain can render when its material is still loading.
