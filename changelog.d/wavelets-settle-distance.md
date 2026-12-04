---
section: Fixed
commits:
  - "perf(water): settle wavelets without rebuilding on speed changes"
---
**Wavelets settle correctly when wave speed is zero.** Changing playback speed keeps the settled shoreline pattern. Changes that do require a new pattern reuse compatible GPU resources.
