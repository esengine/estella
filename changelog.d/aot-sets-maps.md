---
section: Added
commits:
  - "feat(aot): compiled systems use Set and Map and walk arrays, Sets and Maps with for...of"
---
**Compiled systems can use `Set` and `Map`.** A system body or a helper function can create a `Set` or a `Map` and use it within a single call. Keys can be numbers, entities or strings. A `Map` can hold numbers, strings or objects. The supported operations are `has`, `add`, `set`, `get`, `delete`, `clear` and `size`. A `for...of` loop can walk an array, a `Set` or a `Map` (`for (const [key, value] of map)`), and it behaves as in JavaScript: a key added during the loop is visited, and a key deleted before the loop reaches it is skipped. A number key that might be `undefined` keeps the system interpreted.
