---
section: Added
commits:
  - "feat(aot): a system that calls Math.random compiles - the compiled code draws the SDK's mulberry32 from a state the runtime keeps per installed module, seeded from Math.random"
---
**Compiled systems can call `Math.random()`.** A system that used it stayed interpreted, because ECMAScript does not say which numbers it returns and a compiled build could not promise the same ones. It now compiles and draws from the engine's own generator, seeded once when the compiled module loads. The numbers are as random as before but not the same sequence an interpreted run draws, so a compiled and an interpreted run of a game that uses randomness will differ in the same way two interpreted runs already do.
