---
section: Fixed
commits:
  - fix(render): link WebGL shaders in batches during device recovery
---
**WebGL scenes recover sooner after a graphics context loss.** The renderer submits all shader links before waiting for their results, restores their bindings before resuming drawing, and discards the old frame's GPU fence when the context is lost.
