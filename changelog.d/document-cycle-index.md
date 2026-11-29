---
section: Changed
commits:
  - perf(document): reuse entity indexes during cycle checks
---
**Large scene hierarchies validate faster.** Scene and prefab validation use their existing entity indexes to detect parent cycles.
