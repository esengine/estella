---
section: Changed
commits:
  - perf(terrain): avoid rewriting unchanged patch transforms
---
**Terrain and planets skip redundant patch transform writes.** Placement comparisons use the same precision as the stored transforms, so a stationary patch no longer triggers updates because of rounding.
