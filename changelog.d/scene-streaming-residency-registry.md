---
section: Fixed
commits:
  - fix(scene): restore streaming residency after registry replacement
---
**Streamed cells return after a world population is replaced.** Cells still in range load in the replacement registry, including those inside the hysteresis band. A pending operation from the previous population leaves the new load alone.
