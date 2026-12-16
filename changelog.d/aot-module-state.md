---
section: Added
commits:
  - "feat(aot): a system that keeps its state in its module's own top-level lets compiles - the export appends accessors to the module, and the runtime fills the module's resource from them before each call and writes it back after"
---
**Compiled systems can use their module's own variables.** A system that keeps a timer, a counter or a flag in a top-level `let` beside it (`let timer = 0`, `let spawned = 0`, `let armed = false`) used to stay interpreted. It now compiles: the export adds a few lines to that module so the compiled system reads and writes the same variable the rest of the game sees. Variables that start as a number or a boolean qualify; one that may hold `null`, a string or an object, or one declared inside a function, still keeps its system interpreted. `x++` and `x--` written as statements now compile too.
