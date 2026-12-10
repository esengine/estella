---
section: Fixed
commits:
  - fix(render): preserve draw order across batched screen canvases
---
**Screen canvases keep their shared draw order after batching.** When draws from two canvases interleave, the renderer sorts them together so translucent controls stack in the authored order.
