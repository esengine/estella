---
section: Added
commits:
  - "feat(aot): compiled functions may call each other in a cycle"
---
**Compiled functions may call each other in a cycle.** Two or more functions of a compiled module that call one another, such as `isEven` calling `isOdd` and back, now compile, as does a function calling one written after it. Before, neither function of such a pair was compiled. When one function of a cycle cannot be compiled, every function that calls it is left out too, and the build says which function stopped it and why.
