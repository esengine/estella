---
section: Added
commits:
  - "feat(aot): compiled functions take unknown, and a loop left by name keeps what it wrote"
---
**Compiled TypeScript now has `unknown`.** Values of any type compile with `typeof`, `Array.isArray`, `instanceof`, `===` and `as`, in fields, arrays and tables such as `Record<string, unknown>`. Two types used together may now have a field of one name holding different kinds of array.
