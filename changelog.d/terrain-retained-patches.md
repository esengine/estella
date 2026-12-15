---
section: Changed
commits:
  - perf(terrain): reuse unchanged patch placements across LOD cuts
---
**Moving across terrain takes less CPU time when the visible level of detail changes.** The engine skips component reads for retained patches whose transform, mesh and atlas data still match. It checks all patches when the change history is incomplete.
