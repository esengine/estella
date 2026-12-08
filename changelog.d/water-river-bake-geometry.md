---
section: Changed
commits:
  - perf(water): reuse river geometry across water field texels
---
**Water zones with rivers bake faster.** The bake computes river lengths and segment slopes once per river, so large terrain scenes spend less time preparing the water field that vegetation placement depends on.
