---
section: Changed
commits:
  - perf(render): merge draw commands directly in sorted order
---
**Draw batching copies fewer commands when the scene needs sorting.** The renderer merges commands in their sorted order as it builds the final draw list. This reduces CPU work when many submitted draws merge into a small number of batches.
