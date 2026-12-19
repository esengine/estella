---
section: Added
commits:
  - "feat(aot): compiled systems share module objects across files, call Material setters, and run queries with .without()"
---
**More systems can be compiled.**

- **Module objects.** A top-level `const` object such as `export const session = { paused: false, fallenFor: 0 }` is now shared with compiled systems. Its number and boolean members are read and written in place, from its own file and from any file that imports it. A one-line helper beside it that reads it, such as `frozen()`, is compiled too. Members holding anything else stay on the host, and a system that uses one names it in its diagnostic.
- **Material setters.** `Material.setUniform`, `setSwitch`, `setBlendMode`, `setDepthTest`, `setDepthWrite`, `setDepthBias` and `setCull` are compiled.
- **`.without()` queries.** Queries filtered with `Query(...).without(X)` are compiled for Web builds. Native builds run these systems interpreted.

**Fixed.** A compiled system no longer reads a stale value from a module object that some code changes at run time. Before, a member's starting value was built into the compiled code.
