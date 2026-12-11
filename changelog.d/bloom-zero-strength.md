---
section: Changed
commits:
  - perf(render): skip bloom passes at zero volume strength
---
**Bloom at zero intensity skips its rendering work.** Scene volumes resume Bloom as soon as its blended intensity becomes nonzero, including when a camera crosses a volume boundary.
