---
section: Changed
commits:
  - perf(render): filter caustic receivers before preparing meshes
---
**Water caustics take less CPU time to prepare in scenes with many meshes.** The renderer checks which meshes belong in each caustic receiver pass before resolving their transforms and bounds.
