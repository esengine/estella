---
section: Added
commits:
  - "feat(aot): a system that calls a resource's methods or chains Commands compiles - the compiled code records each call and the runtime makes it after the system, in order, as Commands are flushed"
---
**Compiled systems can call a resource's methods and chain `Commands`.** A system that called `trail.clear(entity)`, `fsm.fire(entity, 'replay')` or `cmds.spawn().insert(Transform, { ... })` used to stay interpreted. It now compiles: the compiled code records each call and the engine makes it right after the system, in the order written — as `Commands` already work. A call whose arguments build objects other than plain `{ ... }` literals, or arrays, still keeps the system interpreted. On desktop, Android and iOS these systems stay interpreted for now.
