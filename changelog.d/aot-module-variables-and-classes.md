---
section: Added
commits:
  - "feat(aot): compiled functions use module variables, classes and assignments as values"
---
**Compiled TypeScript now has module variables and classes.** Functions may read and write `let` and `const` variables at the top of a file, and use classes without `extends` or type parameters: fields, constructors, methods, accessors, static methods and `#private` names. `i++`, `x = y = 0` and other assignments may stand inside an expression, and `1 | 2 | 4`, `ReadonlyMap` and `ReadonlySet` are understood as types. A function that cannot be compiled now says which part of which type is the reason. Two files that each have a function of the same name no longer get one another's.
