---
section: Fixed
commits:
  - fix(render): stabilize lower cloud shadows at low sample counts
---
**Cloud shadows** — Uniform clouds no longer cast a mottled pattern on terrain when using few shadow samples. The lower layer now keeps its integrated thickness as the sample positions change.
