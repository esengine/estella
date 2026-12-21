---
section: Added
commits:
  - "feat(aot): compiled functions take collections of anything, and constants the module reads as it loads"
---
**Compiled TypeScript's collections hold anything.** `number[][]`, `boolean[]`, `(number | string)[]`, `Map<string, Set<T>>`, tables of tables and Maps keyed by objects compile, and Sets and Maps are passed between JavaScript and compiled code. Union members may use one field name for different objects (`{ type: 'a', clips: A[] } | { type: 'b', clips: B[] }`). A module's constant tables compile even when code that runs at load reads them. Storing an array element that is not there where a number is expected now throws, where such a function was left to JavaScript.
