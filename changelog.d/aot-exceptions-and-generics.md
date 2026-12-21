---
section: Added
commits:
  - "feat(aot): compiled functions throw, catch and take type parameters"
---
**Compiled TypeScript now has exceptions and generics.** `throw`, `try`, `catch` and `finally` compile, and an error that leaves the compiled code reaches JavaScript as the `Error`, string or number it was thrown as. Generic functions and classes (`last<T>(xs: T[])`, `new Pool<Bullet>()`) are compiled once for each set of types they are used with. `break outer` and `continue outer` compile too.
