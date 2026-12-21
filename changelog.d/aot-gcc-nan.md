---
section: Fixed
commits:
  - "perf(aot): indices are worked out as integers, small functions are written where they are called, and what does little stays in JS"
---
**C built with GCC no longer takes a very large negative number for `NaN`.** GCC 16.1 could compile `x !== x` as true for a number below -2^63 in a function that also used it in a bitwise operation. The flags for GCC turn that optimisation off.
