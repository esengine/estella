---
section: Fixed
commits:
  - fix(render): discard incomplete GPU timing frames
---
**GPU profiling keeps complete frame samples.** If GPU timing runs out of queries or cannot allocate one, the profiler retains the latest complete result and resumes on the next frame.
