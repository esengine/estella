---
section: Changed
commits:
  - perf(render): precompute shadow tile projection terms
---
**Shadow receivers reuse projection calculations.** Lit surfaces reuse values calculated once per shadow tile, reducing GPU work in scenes with many shadowed models.
