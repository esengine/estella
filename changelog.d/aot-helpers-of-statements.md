---
section: Changed
commits:
  - "feat(aot): a system calling a helper of statements compiles - the helper is a C function of its own, and a compiled module's stack is a block of the engine heap"
---
**A system that calls a helper with loops, branches or locals now compiles.** Before, a system calling any function that was more than one `return` ran interpreted in an export. Such a helper is now compiled whole and called from the system's native or WebAssembly code: loops, early returns, local variables, objects held by value, helpers calling helpers and themselves. A helper that makes a string, an array or an object kept in an array still leaves its system interpreted, and the build says why; so does one that calls `Math.random`. A compiled WebAssembly module also gets its own stack on the engine's heap: it used to start at a fixed address that, in memory shared with the engine, belongs to the engine's own data.
