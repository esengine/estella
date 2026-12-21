---
section: Added
commits:
  - "feat(aot): compiled functions ask things of the objects JS holds, and `xs[i] ?? 'none'` is no longer read as a number"
---
**Compiled TypeScript can now use objects that stay in JavaScript.** A function that takes such an object, or reads one a module exports, compiles: it reads and writes the object's fields, calls its methods and catches what they throw. Each such step costs more than it does in JavaScript, so a build compiles only the functions that have computing of their own to do beside it.
