---
section: Changed
commits:
  - perf(scene): prune origins from recent world removals
---
**Streaming cells spend less time cleaning up scene origins.** After a cell unloads, the next load checks the removed entities instead of rescanning the origins of all resident cells. Large unloads can still trigger a full cleanup when the removal history is exhausted.
