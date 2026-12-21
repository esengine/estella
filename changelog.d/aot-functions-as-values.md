---
section: Added
commits:
  - "feat(aot): compiled functions hold functions as values, call array methods with them, and let go of values that hold each other"
---
**Compiled TypeScript now has functions as values.** Arrow functions and functions inside others, callbacks kept in fields and arrays, `cb?.(x)`, and `forEach`, `map`, `filter`, `some`, `every`, `find`, `findIndex`, `reduce` and `sort` compile. So do types that hold themselves, such as a tree whose nodes know their parent; values that only hold each other are found and freed. A loop that reads a typed array through its object's field, `grid.data[i]`, now looks the array up once.
