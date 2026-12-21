---
section: Added
commits:
  - "feat(aot): compiled functions use tuples, patterns and typed arrays they make, keep and return"
---
**Compiled TypeScript now has tuples, destructuring and typed arrays as values.** `[number, number, number]` and tuples of several types, `const [x, , z] = v`, `{ a, b = 1 }`, patterns in parameters, `[a, b] = [b, a]` and `[...v, 1]` compile. A function may make a `Float32Array` or any other typed array, keep it in a field or a variable and return it, with `set`, `fill`, `slice`, `subarray` and `for...of`. Hold one in a `const` before a long loop: reading it through its object's field each time is slower.
