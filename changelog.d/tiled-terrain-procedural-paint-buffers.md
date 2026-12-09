---
section: Changed
commits:
  - perf(terrain): reuse procedural paint weights for tiled pages
---
**Tiled terrain reuses material weight buffers while encoding procedural paint.** The page encoder reads weights immediately, while custom repaint callbacks keep their own per-sample values.
