---
section: Fixed
commits:
  - fix(profiler): recover from dropped GPU pass samples
---
**GPU pass profiling recovers after a failed or skipped readback.** The profiler drops incomplete frames and resumes reporting complete samples as soon as they are available.
