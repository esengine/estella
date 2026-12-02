---
section: Changed
commits:
  - perf(render): reuse quad index data across frames
---
**Sprite and UI batches reuse quad indices already in the GPU buffer.** Ordinary, tiled, and nine-slice sprites save repeated index generation and uploads.
