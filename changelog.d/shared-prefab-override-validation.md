---
section: Changed
commits:
  - perf(prefab): reuse entity indexes during override validation
---
**Prefab override validation is faster for assets with many shared nested instances.** A validation pass reuses each prefab's entity index across instances and nested addresses.
