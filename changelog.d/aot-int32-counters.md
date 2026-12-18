---
section: Changed
commits:
  - "perf(aot): compiled loops keep counters in 32-bit integers where their bounds allow"
---
**Compiled number-crunching loops run faster.** When a compiled system or kernel loops up to an array's length or another bound that fits in 32 bits, its counter is now kept as a 32-bit integer, which the C compiler can turn into floating point several values at a time. A spectral-norm benchmark went from 0.146 s to 0.091 s, now ahead of the same algorithm written by hand in C. Results are unchanged bit for bit; a bound too large for 32 bits runs the loop as before.
