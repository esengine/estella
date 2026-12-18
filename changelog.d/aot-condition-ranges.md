---
section: Changed
commits:
  - "perf(aot): compiled code skips the bounds check on an array read that comparisons joined by &&, || or ! already hold inside the array"
---
**Compiled code drops more array bounds checks.** A read such as `xs[i]` inside `while (i < n && i < xs.length)`, after `if (k < 0 || k >= xs.length) return`, or in `k >= 0 && k < xs.length ? xs[k] : 0` is now known to be inside the array and reads it without a check, and a loop counter bounded so is kept as a 32-bit integer where its bound allows. Answers are unchanged.
