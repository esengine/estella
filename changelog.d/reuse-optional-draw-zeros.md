---
section: Changed
commits:
  - perf(render): reuse zero blocks within draw submission
---
**Draw submission reuses zero uniform bindings for optional effects.** Consecutive draws without probe lighting, planar reflection or soft clipping share the same bindings. Switching back from an effect restores the zero block.
