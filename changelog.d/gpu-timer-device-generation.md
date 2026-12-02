---
section: Fixed
commits:
  - fix(profiler): refresh GPU timings after device recovery
---
**GPU profiling clears stale timings when the graphics device recovers or the timing mode changes.** Recovered devices check their query support again and report fresh timings as samples arrive.
