---
section: Added
commits:
  - "feat(aot): compiled functions take objects used as tables, spreads, and more string and array methods"
---
**Compiled TypeScript now has objects used as tables.** `Record<string, T>` and `{ [id: number]: T }` compile with `delete`, `in`, `??=`, `for...in` and `Object.keys`, `values` and `entries`, in the order JavaScript lists keys. So do spreads in arrays and calls, `new Set(xs)` and `new Map(pairs)`, `split`, `replace`, `trim`, `padStart`, `join`, `concat`, `splice`, `at` and `Number.isFinite`.
