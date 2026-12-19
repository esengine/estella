---
section: Added
commits:
  - "feat(aot): compiled systems compare and assign a resource's string fields"
---
**Compiled systems can use a resource's string fields.** A resource field whose default is a string, such as `phase: 'playing'`, can now be compared with a string literal and assigned one in a compiled system (`if (run.phase === 'playing')`, `run.phase = 'won'`), with the same result as the interpreter. A value that is not a string, or one the system leaves alone, is kept as it was.
