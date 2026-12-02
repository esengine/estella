---
section: Changed
commits:
  - perf(render): reuse unchanged GL scissor rectangles
---
**Clipped UI batches issue fewer WebGL state calls.** Sprites, text, and other draws sharing a mask reuse its rectangle until a draw or scoped clear changes it.
