---
section: Changed
commits:
  - "perf(aot): compiled code reads objects, arrays and strings that something else holds without counting them"
---
**Compiled code over arrays of objects runs up to a third faster.** A local or an operand that only reads an object, an array or a string out of an array or a field, while nothing could let it go, now uses it as it is held, with no reference count taken and released around it. A loop over an array of objects no longer counts each element it reads.
