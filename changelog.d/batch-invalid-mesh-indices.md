---
section: Fixed
commits:
  - fix(render): keep invalid triangle indices out of runtime batches
---
**Malformed geometry no longer corrupts neighbouring meshes in a render batch.** Static and composite batching skip meshes with missing, incomplete, or out-of-range triangles and continue grouping the usable meshes.
