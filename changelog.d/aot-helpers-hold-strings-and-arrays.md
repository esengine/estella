---
section: Changed
commits:
  - "feat(aot): a system's helper may hold strings and arrays of numbers - a compiled module allocates on the engine heap and holds no static of its own"
---
**A compiled system's helper may now build strings and arrays of numbers.** A helper a system calls can make `number[]` arrays (push, index, slice and the rest) and strings (literals, `String(n)`, joins, `indexOf`, `slice`...), and its system still compiles. A compiled WebAssembly module now takes its memory from the engine's allocator and keeps its literals in the block it is given beside its stack, so it owns nothing at a fixed address in the memory it shares with the engine; the build fails, rather than shipping it, if a module ever would. A helper holding an object kept in an array, or an array of strings, still leaves its system interpreted: their undefined throws, which a compiled system does not pass on yet.
