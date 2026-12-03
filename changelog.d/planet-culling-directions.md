---
section: Changed
commits:
  - perf(planet): reuse surface directions for page culling bounds
---
**New planet pages spend less CPU time preparing their culling bounds.** Each sampled direction is reused at both ends of the page's height range.
