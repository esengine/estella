---
section: Changed
commits:
  - perf(render): update native texture regions directly from pixel buffers
---
**Native terrain and other dynamic textures can update pixels directly from their source buffer.** This saves a temporary heap copy and lets larger regions upload through the same path.
