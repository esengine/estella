---
section: Changed
commits:
  - "perf(aot): strings are added to in place, parts of them are read where they are, and numbers are written by the shortest-digits algorithm"
---
**Compiled code that builds or scans strings is no longer slower than JavaScript, and often faster.** `s += x` in a loop took time that grew with the square of the length; it now adds to the string where it is, which made 20,000 of them over a hundred times faster. Writing a fraction as text is about 90 times faster. Walking a string with `s[i]`, `charCodeAt` or `slice` makes no strings on the way, and runs at 1.6 to 2.3 times the speed of JavaScript. Long ASCII strings are handed to WebAssembly many units at once.
