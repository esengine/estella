---
section: Added
commits:
  - "feat(aot): compiled functions take and return undefined and null, optional fields and parameters, ?? and ?."
---
**Compiled TypeScript now handles `undefined` and `null`.** A number, boolean, string, array or object may be typed `| undefined` or `| null`, fields and parameters may be optional, parameters may have defaults, and `??`, `?.`, `== null` and narrowing give the answers JavaScript gives. A compiled function also no longer drops a parameter's default or takes a rest parameter as one array: a function with a rest parameter is left to JavaScript. Code built with GCC no longer loses a loop's exit test in one rare case, where a loop ended on the result of a division.
