---
section: Changed
commits:
  - "perf(aot): compiled code over objects, strings and bitwise operators runs faster - objects are pooled, whole numbers are written without a search, ToUint32 is one truncation"
---
**Compiled code that makes objects, writes numbers as text or uses bitwise operators runs faster.** Objects held by reference that are let go of are kept and reused for the next of their size, a whole number below 2^53 turns into text without the digit search, `|`, `&`, `^`, shifts and `Math.imul` on negative numbers no longer take a library call, and GCC builds keep an optimisation pass they had turned off. Answers are the same, to the bit.
