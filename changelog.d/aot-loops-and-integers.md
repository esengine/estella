---
section: Added
commits:
  - "feat(aot): a compiled system may loop and use JS's integer operators - for, while, do, break and continue lower inside a system as they do in the compiler's new language layer, and | & ^ ~ << >> >>> with Math.imul, Math.clz32 and Math.fround compile with JS's wrapping"
---
**Compiled systems can loop and use integer operators.** A system with a `for`, `while` or `do` loop of its own (besides its query loop), or with `|`, `&`, `^`, `~`, `<<`, `>>`, `>>>`, `Math.imul`, `Math.clz32` or `Math.fround`, used to stay interpreted. It now compiles, and gives the same numbers as the interpreted build, including JS's 32-bit wrapping. `Math.min` and `Math.max` also compile with more than two arguments.
