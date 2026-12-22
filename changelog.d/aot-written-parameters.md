---
section: Fixed
commits:
  - "perf(aot): strings are added to in place, parts of them are read where they are, and numbers are written by the shortest-digits algorithm"
---
**Compiled functions may give a parameter that is a string, an array or an object another value.** `function f(s: string) { s += '!'; ... }` let go of the string its caller still held, which could crash or give a wrong answer.
