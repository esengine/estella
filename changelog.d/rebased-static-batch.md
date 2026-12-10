---
section: Fixed
commits:
  - fix(render): keep static batches local in rebased worlds
---
**Static batches preserve mesh positions and shadows at large world coordinates.** Merged vertices are stored near their batch's transform, preserving small offsets during batching and when a batch shrinks.
