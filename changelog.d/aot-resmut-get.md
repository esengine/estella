---
section: Added
commits:
  - "feat(aot): systems that write a ResMut through .get(), or use a resource that also holds strings or objects, can be compiled"
---
**More systems can be compiled.** A system that writes a resource as `const run = runMut.get(); run.cores += 1;` (with or without `as RunData`) is now compiled, writing the same resource the interpreter does. A resource whose defaults include strings or objects is no longer refused as a whole: its number and boolean fields are available to compiled systems, and its other fields stay untouched in JavaScript; a system that reads one of those is still interpreted, with the field named in its diagnostic.
