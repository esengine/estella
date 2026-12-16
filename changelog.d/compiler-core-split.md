---
internal: The compiler's language half moved to its own repository, mounted at compiler/core; what it compiles and the modules it emits are unchanged.
commits:
  - refactor(compiler): the language half moves to compiler/core and owns no engine data - Estella installs its component layouts, resources, ABI sizes and exact trig through one EngineFacts interface, so the core runs its own tests against a small fixture engine
---
