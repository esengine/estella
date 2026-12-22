---
section: Added
commits:
  - "feat(aot): enums, late lets, numbers from text and back, spread Math.max, new Array(n) and other everyday forms compile"
---
**More everyday TypeScript compiles.** Functions that used these forms were left to JavaScript, and now compile:

- `enum` members, numbers or texts, as values and as keys (`{ [Side.Left]: 3 }`), and `let x: T;` given its value later;
- `Number(x)`, `+x`, `parseFloat`, `parseInt`, `toFixed(d)` and `toString(radix)`, digit for digit as V8 writes them;
- an object literal made where an argument goes, a `{}` default, and methods written in an object (`{ run(x) { ... } }`), as long as they do not use `this`;
- `for...of` over an array written there (`['x', 'y'] as const`), over a tuple, over `xs.entries()`, and over a string by character, with `codePointAt` and `String.fromCodePoint`;
- `Math.max(...xs)`, `Math.min(...xs)` and `new Array(n)`.

In the engine's own source, 1,202 of 3,643 exported functions compile, up from 1,123.
