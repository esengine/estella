---
section: Changed
commits:
  - perf(terrain): reuse terrain selection during motion within split thresholds
---
**Moving across terrain takes less CPU time between detail changes.** The engine reuses terrain patches while camera movement stays within the same detail and streaming boundaries. It still updates the view and blends between levels as the camera moves.
