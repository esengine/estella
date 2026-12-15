---
section: Changed
commits:
  - perf(terrain): reuse zoomed terrain cuts between split grid crossings
---
**Turning a zoomed camera takes less CPU time on terrain.** Small rotations reuse the selected terrain patches while the view stays within the same grid boundaries. Crossing an edge still updates the terrain detail.
