---
section: Changed
commits:
  - perf(voxel): reuse the chunk when interpolating nearby samples
---
**Voxel raycasts and distance queries spend less time looking up chunks.** Interpolation reads all eight samples from one lookup when they share a chunk and follows each sample's owner at chunk boundaries.
