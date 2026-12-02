---
section: Changed
commits:
  - perf(render): skip empty height fog samples
---
**Height Fog skips cloud noise that cannot contribute to its light shafts.** It also skips the volume march and composite sampling when the volume ends before the fog starts, while keeping the fog's analytic haze.
