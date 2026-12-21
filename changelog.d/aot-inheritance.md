---
section: Added
commits:
  - "feat(aot): compiled functions take classes that extend others, WeakMaps, and variables set up as the module loads"
---
**Compiled TypeScript now has inheritance.** Classes with `extends`, `super`, `abstract` and overridden methods compile, and so do your own error classes: `class LoadError extends Error` can be thrown, caught with `instanceof`, and reaches JavaScript as a `LoadError` with its fields. `WeakMap` and `WeakSet` keyed by objects compile too. Module variables filled in as a file loads, such as a registry built by `register(...)` calls, no longer keep the functions that read them from being compiled.
