---
section: Changed
commits:
  - perf(ui): traverse canvas pick ancestors once
---
**Selecting overlapping Canvas controls takes less CPU time.** The editor checks clipping masks and selection depth in one hierarchy walk for both screen and world space. Runtime pointer hits skip the mask walk in scenes without masks.
