---
section: Fixed
commits:
  - fix(diagnostics): allocator jitter is not read as a leak
---
**A resource census no longer calls allocator jitter a leak.** An exact byte counter that wobbles by tens of bytes could fit a slope a fraction of a byte above zero and fail the run. A pool or cache byte counter now has to grow by more than one byte a cycle; the smallest real leak the census can see is four.
