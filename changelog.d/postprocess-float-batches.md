---
section: Changed
commits:
  - perf(postprocess): submit camera pass floats in batches
---
**Post-processing submits scalar parameters together.** Camera stacks send groups of scalar uniforms through a shared native and WebAssembly entry point, reducing CPU submission work in scenes with effects such as sky, fog and bloom.
