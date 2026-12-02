---
section: Changed
commits:
  - perf(render): skip redundant WebGL stencil state updates
---
**WebGL reuses stencil state between draws.** Scenes with many sprites or UI elements inside stencil masks spend less CPU time submitting draws.
