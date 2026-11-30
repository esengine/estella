---
section: Changed
commits:
  - perf(world): reuse far proxy meshes across equivalent references
---
**Far-proxy builds reuse meshes referenced by both path and UUID.** A build reads and validates each resolved source once, preserving the geometry of each placed instance.
