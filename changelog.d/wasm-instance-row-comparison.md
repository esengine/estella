---
section: Changed
commits:
  - perf(render): compare instance texture rows with WebAssembly SIMD
---
**SIMD-enabled Web and WeChat builds spend less CPU time checking instance textures for changes.** The renderer compares row bytes in parallel and still uploads changed rows or restores them after a device reset.
